import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
	closeSync,
	constants,
	fstatSync,
	fsyncSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { MAX_IMAGE_BYTES, validateImageUpload } from '../src/lib/server/media';

const DAY = 86_400_000;
const snapshotName = /^edu-nara-(\d{8}T\d{6}Z)\.db$/;

function timestamp(time: number) {
	return new Date(time)
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d{3}/, '');
}

// Board stores immutable, server-generated filenames. Do not follow links or open a FIFO for reading.
function readImage(directory: string, id: string) {
	if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
		throw new Error('Invalid Board media ID');
	}
	const fd = openSync(
		join(directory, id),
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
	);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) throw new Error('Invalid Board media file');
		const bytes = readFileSync(fd);
		if (bytes.length !== stat.size || !validateImageUpload(bytes).ok)
			throw new Error('Invalid Board image');
		return bytes;
	} finally {
		closeSync(fd);
	}
}

function includeMedia(snapshot: string, uploads: string) {
	const db = new Database(snapshot, { fileMustExist: true });
	try {
		// A published snapshot is one standalone file, including for consumers that copy only *.db.
		db.pragma('journal_mode = DELETE');
		db.pragma('synchronous = FULL');
		db.transaction(() => {
			// A previous restore may have retained our versioned backup-only table.
			db.exec(`DROP TABLE IF EXISTS edu_nara_backup_media_v1;
				CREATE TABLE edu_nara_backup_media_v1 (
					id TEXT PRIMARY KEY, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
					content BLOB NOT NULL CHECK (length(content) = size)
				) WITHOUT ROWID`);
			const refs = db.prepare<[], { id: string }>(`
				SELECT image_id AS id FROM board_posts WHERE image_id IS NOT NULL
				UNION SELECT preview_image_id FROM board_posts WHERE preview_image_id IS NOT NULL`);
			const insert = db.prepare(
				'INSERT INTO edu_nara_backup_media_v1 (id, size, sha256, content) VALUES (?, ?, ?, ?)'
			);
			for (const { id } of refs.all()) {
				const bytes = readImage(uploads, id);
				insert.run(id, bytes.length, createHash('sha256').update(bytes).digest('hex'), bytes);
			}
		})();
	} finally {
		db.close();
	}
}

async function main() {
	const { DATABASE_PATH: source, BACKUP_DIR: directory } = process.env;
	const days = Number(process.env.BACKUP_RETENTION_DAYS || 0);
	const now = Number(process.env.BACKUP_NOW || Date.now());
	if (
		!source ||
		!directory ||
		!Number.isSafeInteger(days) ||
		days < 0 ||
		!Number.isSafeInteger(now)
	) {
		throw new Error('Invalid backup settings');
	}
	const stamp = process.env.BACKUP_TIMESTAMP || timestamp(now);
	if (!/^\d{8}T\d{6}Z$/.test(stamp)) throw new Error('Invalid backup timestamp');
	const name = `edu-nara-${stamp}.db`;
	const cutoff = days > 0 ? timestamp(now - days * DAY) : undefined;
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const staging = mkdtempSync(join(directory, '.edu-nara-pending-'));
	try {
		const snapshot = join(staging, 'snapshot.partial');
		closeSync(openSync(snapshot, 'wx', 0o600));
		const live = new Database(source, { readonly: true, fileMustExist: true });
		try {
			await live.backup(snapshot);
		} finally {
			live.close();
		}
		includeMedia(snapshot, process.env.UPLOAD_DIR || join(dirname(source), 'uploads'));
		// Both paths are on the backup filesystem. link(2) atomically fails on any existing target.
		linkSync(snapshot, join(directory, name));
		// Persist the final directory entry before old snapshots become eligible for removal.
		const parent = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
		try {
			fsyncSync(parent);
		} finally {
			closeSync(parent);
		}
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	console.log(`Backup snapshot complete: ${join(directory, name)}`);
	if (cutoff) {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const match = snapshotName.exec(entry.name);
			if (entry.isFile() && entry.name !== name && match && match[1] < cutoff) {
				rmSync(join(directory, entry.name), { force: true });
			}
		}
	}
}

main().catch(() => {
	console.error(
		'Scheduled backup failed. Check database, referenced uploads, destination, timestamp and retention.'
	);
	process.exitCode = 1;
});
