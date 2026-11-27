# Edu Nara

Edu Nara membantu dosen menyiapkan aktivitas, membuka sesi dan membagikan kode kelas. Mahasiswa bergabung lewat `/join` dengan nama tampilan.

## Aktivitas kelas

Audit source pada Jumat, 27 November 2026 menggunakan commit `d718d61`. Editor berada di `/admin/activities/[id]/` dan peserta mengerjakan aktivitas di `/play/[sessionCode]`. Riwayat berikut dapat diperiksa dengan `git show <commit>`.

| Aktivitas | Yang dapat dilakukan di kelas | Editor dan bukti implementasi |
|---|---|---|
| Quiz (Multiple Choice) | Dosen menyusun soal dan opsi, memandu kuis atau mengizinkan pengerjaan mandiri, lalu mengekspor hasil CSV. | `poll` · `90aec47` (27 September 2026), `15c1322` (28 September 2026) |
| Word Cloud | Peserta mengirim kata untuk pertanyaan aktif. Dosen memoderasi respons dan menampilkan awan kata. | `wordcloud` · `6ebf21d` (27 September 2026), `fafb3b8` (28 September 2026) |
| Board | Peserta menaruh kartu teks, tautan atau gambar di kolom. Dosen dapat memoderasi kartu. | `board` · `fb64638` (29 September 2026), `2cf358f` (30 September 2026) |
| Crossword | Dosen menyusun teka-teki silang dan petunjuk. Peserta mengisi kotak, menyimpan progres dan memeriksa jawaban. | `crossword` · `111a15c` (7 Oktober 2026) |

**Draft dengan AI.** Kunci API milik dosen hanya memberi akses untuk membuat draft Board baru berisi judul dan kolom melalui `POST /api/v1/admin/activities` (`32603cb`, 27 Oktober 2026). Dosen meninjau draft dan meluncurkan sesi lewat UI. Kunci ini tidak dapat membaca data kelas, mengedit aktivitas, membuka sesi, atau membuat Quiz, Word Cloud maupun Crossword. [Panduan API AI](docs/EDU-NARA-AI-API.md)

**Jika kelas perlu dipulihkan**, beri operator nama kelas, sesi, dan waktu terakhir kartu masih terlihat (WIB). Minta operator memilih paket lengkap terakhir sebelum kejadian dan memulihkannya pada instance terpisah. Periksa satu kartu yang dikenal melalui tampilan dosen dan peserta, termasuk gambar unggahan dan pratinjau tautan.

Pada Jumat, 27 November 2026, latihan di Pi 5 membuktikan kedua gambar tetap tampil setelah restart. Satu backup produksi juga sudah diverifikasi secara manual pukul 11.12 WIB. Backup harian otomatis belum terkonfirmasi. [Status operasional dan runbook pemulihan](docs/DEPLOY.md#serah-terima-backup-kelas)

## Jalankan lokal

Node >=22.13, pnpm **12.6.0**, compiler C++/make/Python untuk `better-sqlite3`.

```sh
corepack enable
corepack prepare pnpm@12.6.0 --activate
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
# Edit .env secara privat: ADMIN_EMAIL, ADMIN_PASSWORD (16–256 karakter),
# ORIGIN=http://localhost:5173 dan COOKIE_SECURE=false untuk HTTP lokal.
node --env-file=.env --import tsx scripts/start.ts --initialize-only
pnpm dev --host 127.0.0.1
```

DB default `~/.local/share/edu-nara/edu-nara.db`. `DATABASE_PATH` bisa mengganti
lokasinya. **SQLite WAL wajib disk lokal, jangan NFS/SMB** (source boleh di NFS).
Tes selalu memakai `:memory:` atau direktori sementara OS, tidak memakai DB kelas.
Seed tidak memiliki kredensial default dan tidak mengganti password akun lama.
Tidak ada registrasi publik. `pnpm db:migrate` dan `pnpm db:seed` tersedia;
untuk CLI scripts, pass env secara eksplisit (`node --env-file=.env --import tsx ...`).

```sh
pnpm check
pnpm lint
pnpm test:unit
pnpm test:integration
pnpm build
pnpm exec playwright install --with-deps chromium
pnpm test:e2e
```

Build selesai dahulu, baru E2E; jangan build bersamaan dengan Playwright.
E2E menjalankan production build dengan DB temporary dan akun **test-only**,
satu worker, viewport 360/768/1440. Untuk standalone production:
`node --env-file=.env --import tsx scripts/start.ts`.

## Alur

1. Masuk di `/admin/login`, pilih jenis aktivitas di dasbor, lalu siapkan materi melalui editor.
2. Luncurkan sesi; kode enam karakter, status awal draft/lobby. Peserta sudah boleh join, tetapi aktivitas belum tampil.
3. Bagikan tautan `/join?code=...` atau kode; peserta mengisi nama 2–24 karakter dan menunggu dosen.
4. Klik **Buka sesi** untuk menampilkan soal/aktivitas pertama; admin dan peserta mendapat snapshot serta perubahan status/jumlah melalui SSE.
5. **Tutup sesi** menolak peserta baru (rejoin lama tetap bisa); bisa buka kembali.
   **Akhiri sesi** permanen. Cookie hilang berarti identitas baru, bukan pulih lewat nama.

## Kontrak keamanan / batas satu instance

- Drizzle + SQLite WAL, foreign keys ON, migrasi tersimpan di `drizzle/`.
- Scrypt salt acak, opaque admin token SHA-256 di DB, expiry 8 jam, rotasi setiap
  login, logout revokasi. Cookie peserta per sesi `edu_p_<id>`, hash di DB, expiry 24 jam.
- HttpOnly, SameSite=Lax; Secure default. HTTPS selalu Secure. HTTP LAN hanya
  lewat `COOKIE_SECURE=false`, independen dari NODE_ENV; HTTP tidak melindungi password
  dari penyadapan jaringan. Pakai HTTPS untuk publik.
- Untuk mutasi berbasis cookie dari browser, gunakan origin aplikasi yang sama. Set `ORIGIN` URL
  eksternal benar; jangan percaya forwarded headers dari klien sembarang.
- Batas per socket IP / menit: login 10, join 60, aksi dan SSE 120; SSE tambahan
  per identitas 30. 429 + Retry-After. Map maksimum 10.000 key, fail closed saat penuh.
- SSE hanya owner admin/peserta sesi: snapshot atomik, 100 event buffer per sesi,
  200 room maksimum, 500 stream maksimum, queue per stream 32. Klien lambat diputus.
  Last-Event-ID berisi epoch+sequence; cursor usang/restart/malformed mendapat `resync`.
  Heartbeat tiap 20 detik tanpa ACK; abort membersihkan timer dan subscription;
  expiry/logout dicek ulang setiap heartbeat.
- State live dan pembatas laju disimpan dalam memori satu proses. Data sesi dan identitas tersimpan di SQLite.

## Mode kuis dan presentasi

Quiz launch memilih **Terpandu presenter** (default UI baru) atau **Mandiri tanpa timer**. Sesi dimulai sebagai lobby: peserta join dan menunggu, soal belum tampil sampai dosen menekan **Buka sesi**. Setelah dibuka, mode terpandu langsung mengaktifkan soal pertama server-side; timer **mulai otomatis** dari `timeLimit` soal, memakai deadline server bersama, dan dosen hanya punya **Stop timer** serta **Reset timer**. Soal aktif hanya menerima jawaban untuk soal itu, dan timer habis menolak submit. Mode mandiri membolehkan mahasiswa mengerjakan soal mana pun tanpa timer global.

Presenter memakai satu toolbar bawah: navigasi sebelumnya/berikutnya/keluar presentasi duduk sebaris dengan kontrol sesi lain. Kontrol navigasi tetap bisa dipakai lewat keyboard, sentuh, dan fullscreen. Presenter dapat meninjau hasil kuis. Payload soal peserta hanya memuat opsi yang bisa dipilih, tanpa penanda jawaban benar.

Deploy, backup, restore: [docs/DEPLOY.md](docs/DEPLOY.md).
