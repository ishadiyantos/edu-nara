# Delivery Fitur Edu Nara ke Production Pi 5

Target yang disetujui: Pi 5 ARM64, `/DATA/AppData/edu-nara` pada disk lokal.
Path lama `/DATA/App` tidak ada; jangan gunakan. Jangan menaruh DB WAL pada NFS/SMB.
Source boleh disinkron dari workspace NFS, runtime data harus lokal.

## Serah terima backup kelas

**Jumat, 27 November 2026 (WIB).** Paket kelas dapat dipulihkan di staging. Operasi backup harian produksi masih menunggu aktivasi dan bukti eksekusi penjadwal.

| Bukti | Hasil pemeriksaan |
|---|---|
| Layanan produksi, 11.11 WIB | `current` dan tag `edu-nara:20261027T104145Z-35244` cocok. Container healthy, `/health` HTTP 200. Chromium membuka formulir `/join` dan `/admin/login` dengan HTTP 200. Skrip aktif masih versi DB saja. |
| Kandidat | Runtime `06c7f04a7b46eaad4704f93668132388659cef03`; bukti latihan di commit dokumen `8e1232e3e85eba05906332ced3043f7b4e765f9e`. Checkout bersih runtime lulus `./scripts/deploy.sh --dry-run` dan manifest memuat skrip terjadwal. |
| Backup operasional, 11.12 WIB | Container sekali jalan dari image ARM64 yang lulus latihan, UID 1000, memakai bind data produksi hanya-baca dan bind backup biasa. Entry point `scripts/scheduled-backup.ts` selesai dengan retensi 0 untuk pemanggilan ini. Paket `/DATA/AppData/edu-nara/backups/edu-nara-20261127T041203Z.db` lulus integrity, nol pelanggaran foreign key, dan 7/7 ID media cocok ukuran serta SHA-256. |
| Pemulihan dan smoke Board | Di staging, dosen dan peserta melihat unggahan dan pratinjau setelah restart. Di produksi, penggantian container dan smoke Board menunggu jendela serta kelas uji yang disetujui. |
| Penjadwalan dan salinan | Zona waktu host WIB. Crontab root dan akun deploy kosong. Pemeriksaan cron sistem dan unit systemd lokal tidak menemukan pemanggil entry point; tidak ditemukan timer bernama Edu Nara. Belum ada bukti konsumen salinan eksternal aktif. Operator penyimpanan perlu mengonfirmasi tujuan dan waktu salinan terakhir. |

### Memilih paket pemulihan

Pilih **paket lengkap terbaru sebelum kejadian**. Timestamp pada nama file memakai UTC. Gunakan direktori salinan di luar Pi bila itu sumber pemulihan. Simpan kode berikut sebagai `pilih-paket.py` di direktori kerja operator. Jalankan hanya pada snapshot selesai. Pemeriksaan membaca paket tanpa menulis dan mencocokkan semua referensi dengan isi manifest.

```python
import hashlib
import pathlib
import re
import sqlite3
import sys
from datetime import datetime
from contextlib import closing

directory = pathlib.Path(sys.argv[1]).resolve(strict=True)
pattern = re.compile(r"edu-nara-[0-9]{8}T[0-9]{6}Z\.db")
uuid = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
cutoff = sys.argv[2] if len(sys.argv) == 3 else None
if cutoff:
    datetime.strptime(cutoff, "%Y%m%dT%H%M%SZ")
for path in sorted(directory.iterdir(), reverse=True):
    if not pattern.fullmatch(path.name) or path.is_symlink() or not path.is_file():
        continue
    if cutoff and path.name[9:-3] > cutoff:
        continue
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            if list(db.execute("PRAGMA integrity_check")) != [("ok",)]:
                raise ValueError("integrity")
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("foreign keys")
            refs = {r[0] for r in db.execute("""
                SELECT image_id FROM board_posts WHERE image_id IS NOT NULL
                UNION SELECT preview_image_id FROM board_posts WHERE preview_image_id IS NOT NULL
            """)}
            count = len(refs)
            for key, size, digest, data in db.execute(
                "SELECT id, size, sha256, content FROM edu_nara_backup_media_v1"
            ):
                if (key not in refs or not uuid.fullmatch(key) or len(data) != size
                        or hashlib.sha256(data).hexdigest() != digest):
                    raise ValueError("manifest")
                refs.remove(key)
            if refs:
                raise ValueError("incomplete")
        print(f"integrity=ok foreign_keys=0 media_verified={count}", file=sys.stderr)
        print(path)
        break
    except (sqlite3.Error, ValueError, TypeError, OSError):
        print(f"Periksa {path.name}: paket lama, tidak lengkap, atau gagal dibaca.", file=sys.stderr)
else:
    sys.exit("Tidak menemukan paket lengkap yang lolos verifikasi.")
```

```sh
# Tanpa batas waktu: paket valid terakhir. Untuk pemulihan pada waktu tertentu,
# tambahkan batas UTC, misalnya 20261127T041203Z sebagai argumen terakhir.
PACKAGE=$(python3 pilih-paket.py /DATA/AppData/edu-nara/backups) || exit 1
export PACKAGE
```

Perintah itu mencari paket terbaru dalam direktori yang diberikan. Argumen waktu membatasi pilihan hingga detik tersebut, inklusif. Catat peringatan bila kandidat terbaru dilewati. Bila tidak ada paket valid, pertahankan semua artefak dan minta salinan terdahulu pada operator penyimpanan. Untuk menguji pemindahan ke media lain, cocokkan SHA-256 file paket sebelum dan setelah transfer, lalu jalankan pemeriksa pada tujuan. Lanjutkan dengan [restore ke direktori kosong dan verifikasi gambar](#pulihkan-paket-kelas-dengan-media-board).

### Aktivasi dan pengawasan operator

1. Sepakati jendela produksi dan Board sintetis untuk smoke dengan dosen. Catat target `current`, tag dan ID image lama. Deploy dari checkout bersih SHA runtime yang tertera di atas memakai prosedur rilis. Catat waktu WIB, exit code 0, tag/image dan target symlink baru, health dan hasil membuka kartu uji melalui browser.
2. Setelah rilis aktif terverifikasi dan perubahan host disetujui, pasang **hanya job backup** dari contoh cron di bawah pada host berzona WIB. Pertahankan jadwal lain. Gunakan identitas operator yang dapat menjalankan Docker dan menulis log privat. Catat zona waktu, pemanggil, jadwal dan retensi efektif.
3. Sesudah jadwal berjalan, cocokkan waktu dispatch dari jurnal cron dengan baris `Backup snapshot complete` di log job dan timestamp paket baru. Jalankan pemeriksa di atas pada paket tersebut. Jika salinan eksternal aktif, konfirmasikan bahwa paket yang sama tiba dan lolos pemeriksaan di tujuan. Bila ada kegagalan, simpan paket valid sebelumnya, periksa ruang disk, izin mount dan media yang dirujuk, kemudian ulangi backup sebelum menyatakan layanan siap.

**Gate Fase 6** dijadwalkan terpisah setelah aktivasi MVP. Gate mencakup suite lintas fitur, regresi dan uji kapasitas 100 peserta di staging. [Kriteria Fase 6](FEATURES.md#fase-6--stabilitas-akhir-rilis-v10)

## Baseline Pi 5 dan cakupan backup

**Observasi langsung, Jumat, 27 November 2026, pukul 10.57 WIB.** Operator dapat mengulangi pemeriksaan berikut saat berganti rilis. Semua pemeriksaan produksi pada audit ini bersifat baca saja.

| Pemeriksaan | Hasil |
|---|---|
| Git sebelum perubahan dokumentasi | HEAD lokal dan ref GitHub langsung (`git ls-remote origin refs/heads/main`) sama di `d718d6144eca61597db62be84271b840c29c3769` (27 Oktober 2026). |
| Rilis dan proses | `readlink -e /DATA/AppData/edu-nara/current` menunjuk ke `releases/20261027T104145Z-35244` di bawah direktori proyek. Container `edu-nara-app-1` berjalan dengan tag `edu-nara:20261027T104145Z-35244`, image ID `sha256:6c1f5b72baaa59ec103f68eda12e9e1cb4c6e2817005c8b077eed52784a72944`, status `running / healthy`. |
| Hubungan dengan Git | Seluruh 164 berkas terlacak di bawah `src/`, `scripts/`, `drizzle/`, `static/` dan berkas build yang dipilih (Dockerfile, Compose, manifest paket, lockfile, konfigurasi Svelte/Vite) cocok byte demi byte antara HEAD dan `current` melalui SHA-256. Tag memakai ID rilis dan label OCI `org.opencontainers.image.revision` kosong. SHA pembentuk image belum dapat dipastikan. |
| HTTP | `GET http://10.200.10.5:3000/health` memberi HTTP 200 dan `{"ok":true}`. Handler menjalankan `SELECT 1`. Audit ini tidak menjalankan sesi kelas atau latihan restore. |
| Penyimpanan efektif | Docker mengikat `/DATA/AppData/edu-nara/data` ke `/app/data`, dan `/DATA/AppData/edu-nara/backups` ke `/app/backups`. Jalur DB, media dan tujuan backup di container cocok dengan `/app/data/edu-nara.db`, `/app/data/uploads` dan `/app/backups`. Direktori uploads ada di host. |

Untuk mengulang observasi rilis di Pi 5, catat waktu WIB dan bandingkan tag dengan basename target symlink. Ambil hanya field Docker yang diperlukan.

```sh
TZ=Asia/Jakarta date '+%F %T %Z'
readlink -e /DATA/AppData/edu-nara/current
docker inspect -f '{{.Config.Image}} {{.Image}} {{.State.Status}} {{.State.Health.Status}}{{range .Mounts}}{{println}}{{.Source}} -> {{.Destination}}{{end}}' edu-nara-app-1
curl -fsS -w ' HTTP %{http_code}\n' http://10.200.10.5:3000/health
```

**Jalur backup pada rilis tersebut.** Container memuat `scripts/scheduled-backup.ts`. Skrip itu dan CLI manual `scripts/backup.ts` memakai SQLite online backup API. Hasilnya satu file DB. Tabel Board menyimpan `image_id` dan `preview_image_id`; byte gambar disimpan terpisah oleh `src/lib/server/media-storage.ts`. Kedua bind mount memberi persistensi saat container diganti. Menyalin snapshot DB saja meninggalkan kedua jenis gambar di disk asal.

**Jadwal dan konsumen per 27 November 2026.** Crontab akun deploy dan root kosong. Pemeriksaan cron sistem, timer systemd bernama Edu Nara dan referensi langsung ke proyek di unit lokal serta `/usr/local/{bin,sbin}` tidak menemukan pemanggil. Log contoh `/var/log/edu-nara-backup.log` tidak ada. Inventaris berdasarkan metadata di direktori backups menemukan satu file `.db` dan dua file pendamping bersufiks `.db-wal` atau `.db-shm`, seluruhnya bertanggal 29 September 2026. Tidak ada snapshot bernama `edu-nara-YYYYMMDDTHHMMSSZ.db`. Kelengkapan dan integritas file lama belum diuji.

Di repositori, retensi skrip terjadwal mencocokkan pola nama `.db` tersebut, uji maintenance memakai kontrak itu dan contoh restore di bawah menerima `.db`. Audit host tidak menemukan job khusus proyek untuk menyalin media atau mengambil snapshot lama. Jadwal generik tingkat disk/NAS, konsumen di mesin lain, serta salinan operator di luar Pi belum terverifikasi. Operator penyimpanan perlu mengonfirmasi pemanggil, filter nama file, tujuan salinan, retensi dan waktu sukses terakhir sebelum format terjadwal diubah.

**Keputusan untuk tahap 2.** Jika operator menunjukkan mekanisme gabungan, ambil satu hasil selesai dari jalur penyalinan yang sebenarnya. Di staging kosong, pulihkan SQLite beserta uploads dari titik waktu yang sama, jalankan `PRAGMA integrity_check` (hasil `ok`) dan `PRAGMA foreign_key_check` (nol baris). Cocokkan semua ID gambar dan pratinjau unik dari snapshot dengan ukuran dan SHA-256 yang direkam saat backup. Buka kartu bergambar sebagai peserta setelah restart staging. Gunakan kembali mekanisme itu jika pemeriksaan lulus dan pemanggil terjadwal serta salinan akhirnya dapat ditelusuri. Sampai ada bukti tersebut, status pemulihan kelas bergambar tetap terbuka.

**Bukti historis.** Catatan 27 September 2026 mengaitkan `656260e` dengan rilis `20260927T143757Z-656260e`, container healthy dan health sukses. Untuk perbandingan dengan observasi November lihat [riwayat verifikasi Pi 5](PHASE1-VERIFICATION.md).

## Struktur aman

```text
/DATA/AppData/edu-nara/
  private/.env       # deployment user, mode 600; bukan bagian source
  data/              # UID 1000 (node), SQLite WAL
  backups/           # bind tujuan snapshot SQLite
  releases/<id>/     # source immutable per rilis, .env symlink ke private/.env
  current            # symlink hanya dipromosikan setelah healthy
  staging/           # pengujian terpisah, bukan deployment
```

Pemilik platform menyediakan `ADMIN_EMAIL` dan password acak >=16 karakter secara
privat. Tidak ada password default atau registrasi publik. Startup gagal saat DB
baru belum punya seed valid; startup lama tidak mereset password. Setelah akun
dibuat, hapus ADMIN_PASSWORD/ADMIN_EMAIL dari environment deployment jika tidak
lagi diperlukan. Jangan mencetak `.env`, `docker inspect` environment, atau
`docker compose config` tanpa filter ke log/chat.

Untuk HTTP LAN yang disetujui:

```dotenv
ORIGIN=http://10.200.10.5:3000
COOKIE_SECURE=false
EDU_NARA_BIND_IP=10.200.10.5
```

`COOKIE_SECURE=false` terpisah dari NODE_ENV; hanya untuk LAN terpercaya. HTTP
membocorkan password/cookie bagi penyadap jaringan. Untuk publik gunakan HTTPS,
ORIGIN URL eksternal persis, COOKIE_SECURE=true. Jangan membuka port dev Vite.
Jangan mengaktifkan trust forwarded headers tanpa proxy terpercaya yang menyaringnya.

## Rilis per fitur

1. Selesaikan source fitur. Cek terarah auth/keamanan/migrasi/data sebelum aktivasi production; tidak perlu suite luas.
2. Audit diff, stage hanya file task, commit, push GitHub, dan cocokkan `git rev-parse HEAD` dengan `git ls-remote origin refs/heads/main`. Jangan force-push atau ikutkan pekerjaan lain.
3. Siapkan checkout bersih dari SHA yang sudah dipush; jalankan script dari checkout itu. Script mentransfer source direktori kerja, sehingga working tree campuran tidak boleh dideploy.
4. Build ARM64 di Pi 5 sebelum mengganti container aktif. Gunakan release baru dan simpan jalur rollback/data persisten.
5. Tunggu script exit 0; cek `current`, container healthy, `/health`, serta satu alur fitur live. Catat commit SHA dan release yang sama.
6. Test stabilitas luas dilakukan pada tahap akhir MVP. Load/restore/destructive checks hanya pada staging/DB terisolasi, bukan production.

Jika push ditolak atau deploy gagal, laporkan blocker; jangan klaim task selesai. Perubahan dokumentasi saja tidak perlu restart production.

Urutan deploy fitur: source code end-to-end → check/smoke murah seperlunya → push GitHub → deploy production Pi 5 → verifikasi health dan alur nyata. Test stabilitas penuh (lint + unit + integration + E2E semua viewport + load/regression bila perlu) dijalankan setelah fitur-fitur selesai, sebagai gate rilis versi — lihat PLANNING.md §13.
Node22 Docker builder mengompilasi better-sqlite3 native untuk arsitektur host.
`pnpm@12.6.0`, frozen lock, allowBuilds hanya esbuild/better-sqlite3. Runtime
non-root dengan dependency production; migrasi dan seed berjalan sebelum server.

```sh
# Review manifest dan langkah tanpa kontak remote:
./scripts/deploy.sh --dry-run
# Setelah commit dipush, source SHA cocok, dan cek keselamatan terpenuhi:
./scripts/deploy.sh
```

Script transfer tar manifest terpilih (tanpa .env, DB, node_modules), tidak memakai
rsync --delete dan tidak menyentuh aplikasi lain/tunnel. Compose memakai
EDU_NARA_IMAGE, EDU_NARA_DATA_DIR, EDU_NARA_BIND_IP. Folder `data` harus sudah
writable UID1000; `private/.env` milik deployment user mode400/600. `current`
tidak berubah jika health gate gagal, tetapi container yang berjalan mungkin
sudah berubah: lakukan rollback eksplisit. Jangan jalankan `docker system prune`
sebagai troubleshooting rutin.

Health `/health` dan `/api/health` menjalankan query DB nyata. Proxy SSE wajib
mematikan buffering dan idle timeout >60s. Jalankan satu worker, bukan cluster.

## Backup online dan restore terisolasi

Bagian ini referensi operasi, bukan task wajib yang diulang setiap fitur. Periksa keberadaan script dan dukungan env pada release sebelum memasang cron; contoh di bawah bukan bukti job sudah tersedia/aktif.

Runtime **tidak mengandalkan sqlite3 CLI**. `scripts/backup.ts` memakai native
SQLite backup API, mengambil committed WAL secara konsisten, menolak overwrite,
file tujuan mode600. Direktori tujuan wajib ada dan writable user node.

Untuk jadwal otomatis, sediakan direktori backup lokal terpisah, lalu panggil
`node --import tsx scripts/scheduled-backup.ts` via cron di host. Retensi snapshot
aktif hanya bila `BACKUP_RETENTION_DAYS` disetel positif; hapus hanya snapshot
bernama `edu-nara-YYYYMMDDTHHMMSSZ.db`. Gunakan media di luar Pi untuk salinan
pemulihan bencana. Contoh root crontab untuk backup pukul 02.15 WIB pada host berzona WIB:

```cron
15 2 * * * umask 077; cd /DATA/AppData/edu-nara/current && /usr/bin/flock -n /run/lock/edu-nara-backup.lock /usr/bin/docker compose --project-name edu-nara exec -T app node --import tsx scripts/scheduled-backup.ts >> /var/log/edu-nara-backup.log 2>&1
```

Set `DATABASE_PATH=/app/data/edu-nara.db`, `BACKUP_DIR` ke direktori backup persisten
terpisah yang writable user node, dan `BACKUP_RETENTION_DAYS` (mis. `30`) pada
service/container environment. Cron heredity host environment tidak otomatis masuk
ke container; definisikan di compose environment. Jangan arahkan BACKUP_DIR ke
volume produksi yang sama. Backup job gagal tertutup dan mempertahankan snapshot
lama jika snapshot baru gagal. Log perlu rotasi; pastikan job tak berjalan paralel
(jadwal harian tidak tumpang tindih).

`scripts/maintenance.ts` menghapus sesi admin dan token peserta kedaluwarsa, lalu
sesi kelas berstatus `ended` yang usianya melewati `SESSION_RETENTION_DAYS` (default
180 hari). Nilai 0 mempertahankan hanya sesi berakhir hari ini; sesi yang masih hidup
atau draft tidak disentuh. Poll responses/options, peserta, sesi, pertanyaan dan
aktivitas yatim untuk sesi yang sudah memenuhi kriteria ikut dihapus dalam transaksi.
Uji dulu di staging dan verifikasi laporan jumlah baris; retention ini menghapus
riwayat kelas permanen. Ganti hari retensi hanya lewat env container. Belum menghapus
aktivitas yang tanpa sesi.

Salin snapshot selesai ke media backup di luar Pi dan batasi akses (berisi hash akun/nama peserta). Jangan tar/copy DB aktif beserta WAL sembarang lalu menganggapnya backup konsisten.

### Pulihkan paket kelas dengan media Board

Sejak commit `06c7f04`, backup terjadwal menyimpan DB dan media Board dalam satu `edu-nara-YYYYMMDDTHHMMSSZ.db`. Tabel `edu_nara_backup_media_v1` menandai format ini, termasuk ketika jumlah gambarnya nol. CLI manual dan snapshot versi sebelumnya hanya mencakup DB. Jika tabel tersebut tidak ada, pemulihan gambar memerlukan salinan uploads dari waktu yang sesuai.

Di Pi 5, pilih satu paket selesai dari media backup. Siapkan direktori kerja privat di bawah `/DATA/AppData/edu-nara/staging/`. Jalankan langkah berikut sebagai operator UID 1000 di direktori kerja tersebut. Atur `PACKAGE` ke path absolut paket terpilih dan `IMAGE` ke image yang kompatibel. Dalam latihan, image yang dipakai adalah `edu-nara:staging-06c7f04-x7hc`. Pilih direktori tujuan baru pada disk lokal yang cukup untuk DB, hasil ekstraksi dan ruang kerja SQLite.

```sh
umask 077
DEST=$(mktemp -d "$PWD/restored-data-XXXXXXXX")
```

Simpan program berikut sebagai `restore.cjs` di direktori kerja. Program membaca kembali setiap berkas yang ditulis, mencocokkan seluruh ID dengan snapshot, lalu membuang tabel kemasan pada DB hasil restore. Paket asal dipasang hanya-baca.

```js
const fs = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const Database = require('better-sqlite3');
const assert = require('node:assert/strict');
const dest = '/app/data';
assert.equal(fs.readdirSync(dest).length, 0, 'Direktori tujuan harus kosong');
const file = join(dest, 'edu-nara.db');
fs.copyFileSync('/input/package.db', file, fs.constants.COPYFILE_EXCL);
fs.chmodSync(file, 0o600);
const db = new Database(file, { fileMustExist: true });
try {
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal(db.pragma('foreign_key_check').length, 0);
  const refs = new Set(db.prepare(`
    SELECT image_id AS id FROM board_posts WHERE image_id IS NOT NULL
    UNION SELECT preview_image_id FROM board_posts WHERE preview_image_id IS NOT NULL
  `).pluck().all());
  const total = refs.size;
  const uploads = join(dest, 'uploads');
  fs.mkdirSync(uploads, { mode: 0o700 });
  for (const row of db.prepare('SELECT * FROM edu_nara_backup_media_v1').iterate()) {
    assert.match(row.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.ok(refs.delete(row.id), 'Media tidak dirujuk');
    const path = join(uploads, row.id);
    fs.writeFileSync(path, row.content, { flag: 'wx', mode: 0o600 });
    const bytes = fs.readFileSync(path);
    assert.equal(bytes.length, row.size);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256);
  }
  assert.equal(refs.size, 0, 'Ada media yang belum dipulihkan');
  db.exec('DROP TABLE edu_nara_backup_media_v1; VACUUM');
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal(db.pragma('foreign_key_check').length, 0);
  console.log('integrity=ok foreign_keys=0 media_verified=' + total);
} finally { db.close(); }
```

Jalankan dari direktori yang memuat `restore.cjs` dengan variabel di atas sudah diisi.

```sh
set -eu
test -f "$PACKAGE"
test -d "$DEST"
test -z "$(ls -A "$DEST")"
docker run --rm -i --network none --read-only --user 1000:1000 \
  --mount "type=bind,src=$PACKAGE,dst=/input/package.db,readonly" \
  --mount "type=bind,src=$DEST,dst=/app/data" \
  --entrypoint node "$IMAGE" - < restore.cjs
```

Lanjutkan setelah proses keluar dengan kode 0, `integrity=ok`, `foreign_keys=0` dan jumlah media sesuai. Bila pemeriksaan gagal, pertahankan paket asal, biarkan instance restore berhenti dan ulangi pada direktori baru setelah penyebabnya diketahui.

Pada project Compose staging, pasang hanya `$DEST:/app/data` untuk service `restored`. Gunakan image yang sama, `DATABASE_PATH=/app/data/edu-nara.db`, `UPLOAD_DIR=/app/data/uploads`, bind `127.0.0.1:19372:3000`, `ORIGIN=http://127.0.0.1:19372` dan `COOKIE_SECURE=false` untuk HTTP loopback ini. Setelah `docker compose create restored`, periksa mount dan port sebelum memulai service. Login dosen memakai akun dari DB hasil restore.

```sh
docker inspect -f '{{range .Mounts}}{{println .Source .Destination}}{{end}}{{json .HostConfig.PortBindings}}' "$(docker compose ps -aq restored)"
docker compose start restored
curl -fsS http://127.0.0.1:19372/health
```

Buka sesi Board dosen dan gunakan profil browser terpisah untuk peserta yang berhak melihat kartu. Periksa teks, unggahan dan pratinjau. Jalankan `docker compose restart restored` dalam project staging, tunggu health kembali 200 lalu buka ulang kedua halaman dengan cache kosong dan identitas semula.

### Hasil latihan Pi 5, Jumat, 27 November 2026

Pukul **11.08–11.09 WIB**, latihan berjalan pada NVMe ext4 di `/DATA/AppData/edu-nara/staging/restore-board-X7HclWOm/`. Image ARM64 `edu-nara:staging-06c7f04-x7hc` dibangun dari berkas build milik commit GitHub `06c7f04a7b46eaad4704f93668132388659cef03`. Image ID `sha256:29f54a5cde9ee8033a1324079e38aed79973884b1f0b48e294508a880f8fd494` dan label OCI revision diperiksa langsung.

Project Compose `edu-restore-x7hc` memakai port loopback 19371 untuk sumber dan 19372 untuk hasil restore. Sebelum startup, pemeriksaan Docker mencocokkan bind mount sumber dengan `source-data/` dan `packages/`, serta bind mount tujuan dengan `restored-data/` yang masih kosong. Satu kartu sintetis berstatus approved memuat teks, unggahan PNG, dan PNG pratinjau tersimpan. Pratinjau disiapkan sebagai fixture lokal. Peserta uji bergabung dalam sesi terbuka dan dapat melihat kartu penulis lain.

Berikut urutan yang dijalankan dari direktori latihan setelah fixture tersedia. Berkas `restore.sh` berisi blok `docker run` beserta pemeriksaan tujuan di atas.

```sh
docker compose exec -T source node --import tsx scripts/scheduled-backup.ts </dev/null
docker compose stop source
export IMAGE=edu-nara:staging-06c7f04-x7hc
export PACKAGE="$PWD/packages/edu-nara-20261127T040823Z.db"
export DEST="$PWD/restored-data"
sh restore.sh
docker compose start restored
```

| Pemeriksaan | Hasil |
|---|---|
| Backup dan ekstraksi | Backup berjalan sebagai UID 1000. Satu kartu, dua ID unik, dua berkas pulih. Ukuran dan SHA-256 keduanya cocok dengan paket. Pemeriksaan terpisah terhadap direktori uploads asli juga cocok untuk 2/2 berkas. |
| SQLite dan HTTP | Sesudah ekstraksi dan sesudah restart, `integrity_check` menghasilkan `ok` dan `foreign_key_check` menghasilkan nol baris. Health setelah restart mengembalikan HTTP 200. |
| Chromium sebelum restart | Pemilik sesi melalui halaman presenter dan peserta melalui halaman bermain masing-masing melihat teks kartu, unggahan 64 × 48 piksel, serta pratinjau 80 × 36 piksel. Kedua URL media terautentikasi memberi HTTP 200 dan SHA-256 sesuai gambar asal. |
| Chromium sesudah restart | Waktu mulai container berubah. Dengan identitas semula dalam konteks browser baru, kedua peran kembali melihat teks dan kedua gambar. Dekode gambar, dimensi, HTTP 200 dan SHA-256 lulus kembali untuk setiap peran. |

Empat tangkapan kartu ada di subdirektori privat `render/` pada direktori latihan. Container sumber berhenti sebelum ekstraksi dan container restore dihentikan setelah verifikasi. Bukti ini berlaku untuk paket sintetis dari image kandidat. Aktivasi produksi dan pembuktian job backup operasional masih menunggu tahap berikutnya.

### Snapshot DB lama atau CLI manual

Pulihkan salinan DB lama di direktori staging kosong. Jalankan pemeriksaan integritas dan foreign key. Untuk kelas yang merujuk gambar, cari salinan uploads yang sesuai, periksa setiap ID, lalu ulangi pemeriksaan kartu melalui dosen dan peserta. Tanpa salinan uploads yang sesuai, laporkan gambar yang belum dapat dipulihkan.

### Rollback rilis aplikasi

Jika deploy gagal atau smoke Board gagal, operator memeriksa container aktual, target `current`, dan kompatibilitas skema. Untuk kandidat `06c7f04`, perubahan tabel pengemasan terjadi pada salinan backup. Catat `PREVIOUS` sebagai path absolut release lama sebelum deploy. Pada jendela rollback yang disetujui, gunakan image lama yang sudah tersimpan, bind data dan backup yang sama, serta konfigurasi privat release tersebut. Pada Pi 5:

```sh
(
set -eu
base=/DATA/AppData/edu-nara
test "$(dirname "$(realpath -e "$PREVIOUS")")" = "$base/releases"
export EDU_NARA_IMAGE="edu-nara:$(basename "$PREVIOUS")"
export EDU_NARA_BIND_IP=10.200.10.5 EDU_NARA_DATA_DIR="$base/data" EDU_NARA_BACKUP_DIR="$base/backups"
exec 9>>"$base/.deploy.lock"
flock -n 9
docker image inspect --format '{{.Id}}' "$EDU_NARA_IMAGE"
docker compose --project-name edu-nara --env-file "$base/private/.env" -f "$PREVIOUS/compose.yaml" up -d --no-build --no-deps --wait app
test "$(docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' edu-nara-app-1)" = "$EDU_NARA_IMAGE healthy"
curl -fsS http://10.200.10.5:3000/health
ln -s "$PREVIOUS" "$base/.current-rollback-$$"
mv -Tf "$base/.current-rollback-$$" "$base/current"
readlink -e "$base/current"
)
```

Verifikasi kembali Board uji dan kemampuan backup dari image yang aktif. Bila skema tidak kompatibel, pertahankan data produksi dan lanjutkan pemulihan terisolasi bersama operator. Rollback aplikasi ke image Oktober juga mengembalikan skrip terjadwal ke format DB saja.
