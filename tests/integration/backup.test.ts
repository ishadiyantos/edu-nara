import { expect, test } from 'vitest';
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { openDatabase } from '../../src/lib/server/db/client';
test('online backup restores full committed WAL data and refuses overwrite', () => {
	const dir = mkdtempSync(join(tmpdir(), 'edu-backup-')),
		source = join(dir, 'source.db'),
		target = join(dir, 'backup.db');
	const store = openDatabase(source);
	try {
		store.sqlite
			.prepare('INSERT INTO admin_users VALUES (?,?,?,?)')
			.run('id', 'teacher@example.test', 'hash', 1);
		const run = () =>
			spawnSync(process.execPath, ['--import', 'tsx', 'scripts/backup.ts', target], {
				env: { ...process.env, DATABASE_PATH: source },
				encoding: 'utf8'
			});
		expect(run().status).toBe(0);
		expect(run().status).toBe(1);
		const restored = openDatabase(target);
		expect(restored.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
		expect(restored.sqlite.prepare('SELECT count(*) n FROM admin_users').get()).toEqual({ n: 1 });
		restored.sqlite.close();
	} finally {
		store.sqlite.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

function scheduled(env: NodeJS.ProcessEnv): Promise<number | null> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/scheduled-backup.ts'], {
			env: { ...process.env, ...env },
			stdio: 'ignore'
		});
		child.once('error', reject);
		child.once('close', resolve);
	});
}

test('one concurrent publisher wins; copying the single file restores WAL rows and both media types', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'edu-board-backup-'));
	const source = join(dir, 'live.db');
	const backups = join(dir, 'backups');
	const uploads = join(dir, 'media');
	const store = openDatabase(source);
	try {
		const image = randomUUID(),
			preview = randomUUID();
		const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x01]);
		const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0x02]);
		mkdirSync(uploads);
		writeFileSync(join(uploads, image), jpeg);
		writeFileSync(join(uploads, preview), png);
		writeFileSync(join(uploads, randomUUID()), jpeg); // unreferenced file
		store.sqlite.exec(`
			INSERT INTO admin_users VALUES ('a','a@example.test','hash',1);
			INSERT INTO activities (id,owner_id,title,type,created_at) VALUES ('b','a','Board','board',1);
			INSERT INTO live_sessions (id,activity_id,code,state,created_at) VALUES ('s','b','ABC123','open',1);
			INSERT INTO participants (id,session_id,display_name,token_hash,expires_at,created_at)
				VALUES ('p','s','Test','hash',2,1);
			INSERT INTO board_columns (id,activity_id,title,position,created_at) VALUES ('c','b','Test',0,1);
		`);
		const card = store.sqlite.prepare(`INSERT INTO board_posts
			(id,session_id,column_id,participant_id,body,image_id,preview_image_id,created_at,updated_at)
			VALUES (?,'s','c','p','Card',?,?,1,1)`);
		card.run('card1', image, preview);
		card.run('card2', preview, null); // the preview is also referenced by another post
		expect(statSync(source + '-wal').size).toBeGreaterThan(0);
		const env = {
			DATABASE_PATH: source,
			BACKUP_DIR: backups,
			UPLOAD_DIR: uploads,
			BACKUP_TIMESTAMP: '20261101T000000Z',
			BACKUP_RETENTION_DAYS: '0'
		};
		expect((await Promise.all([scheduled(env), scheduled(env)])).sort()).toEqual([0, 1]);
		const filename = 'edu-nara-20261101T000000Z.db';
		expect(readdirSync(backups)).toEqual([filename]);
		const target = join(backups, filename);
		expect(statSync(target).mode & 0o777).toBe(0o600);
		const copied = join(dir, 'restored.db');
		copyFileSync(target, copied);
		const restored = new Database(copied, { readonly: true });
		try {
			expect(restored.pragma('integrity_check', { simple: true })).toBe('ok');
			expect(restored.pragma('foreign_key_check')).toEqual([]);
			expect(
				restored
					.prepare('SELECT image_id, preview_image_id FROM board_posts WHERE id=?')
					.get('card1')
			).toEqual({ image_id: image, preview_image_id: preview });
			const manifest = restored.prepare('SELECT * FROM edu_nara_backup_media_v1');
			expect(manifest.all()).toEqual(
				expect.arrayContaining(
					[
						[image, jpeg],
						[preview, png]
					].map(([id, content]) => ({
						id,
						content,
						size: content.length,
						sha256: createHash('sha256').update(content).digest('hex')
					}))
				)
			);
			expect(manifest.all()).toHaveLength(2);
		} finally {
			restored.close();
		}

		// Even with retention enabled and the previous backup expired, failed jobs preserve it.
		const later = {
			...env,
			BACKUP_TIMESTAMP: '20261105T000000Z',
			BACKUP_NOW: String(Date.parse('2026-11-05T00:00:00Z')),
			BACKUP_RETENTION_DAYS: '1'
		};
		rmSync(join(uploads, preview));
		expect(await scheduled(later)).toBe(1);
		symlinkSync(join(uploads, image), join(uploads, preview));
		expect(await scheduled(later)).toBe(1);
		expect(readdirSync(backups)).toEqual([filename]);
		expect(readFileSync(target)).toEqual(readFileSync(copied));
	} finally {
		store.sqlite.close();
		rmSync(dir, { recursive: true, force: true });
	}
}, 30000);
