# seru24

Aplikasi secure chat (pesan terenkripsi end-to-end), web + Android.

> **Catatan:** `mobile-rust/` (Rust + Slint) hanya eksperimen. Aplikasinya cepat tetapi masih banyak bug dan belum kompatibel, jadi dihentikan dan dibiarkan apa adanya. Aplikasi Android yang dipakai adalah `mobile/` (React Native).

- `web/` — Nuxt (deploy ke Vercel, root directory: `web`, https://seru24.vercel.app)
- `web/shared/` — kode bersama web dan mobile: kripto, enkripsi transport, sesi, akun, E2EE, realtime, dokumen
- `mobile/` — React Native 0.88 tanpa Expo (Android 10+), memakai `web/shared` lewat Metro
- `supabase/` — migrasi SQL (`migrations/`) dan skrip bantu (`scripts/`)
- `doc/` — rancangan database, keamanan password/transport, keamanan API (`keamanan-api.md`), diagram alur (draw.io)
- `release_apk.ps1` — build APK rilis lalu unggah ke Google Drive (link tetap) + info versi untuk pembaruan di aplikasi
- `get_dump_db.ps1` / `get_restore_dump_db.ps1` — backup seluruh database lalu pindahkan ke proyek Supabase lain tanpa migrasi

## Deploy di tempat lain

Semua konfigurasi ada di **`web/.env.example`** (server + web) dan **`mobile/.env.example`** (Android), lengkap
dengan komentar **WAJIB / OPSIONAL**. Salin ke `.env` masing-masing; file `.env` tidak ikut git.

### Yang dibutuhkan

| Layanan | Wajib? | Untuk apa | Bila tidak ada |
|---|---|---|---|
| **Supabase** (tier gratis cukup) | Wajib | Auth, database `seru24`, Realtime | Aplikasi tidak jalan |
| **Vercel** (atau hosting Node lain) | Wajib | Server Nuxt: halaman web + `/api/*` | — |
| **Node.js 22+** | Wajib | Build web dan mobile | — |
| **GitHub Actions** | Opsional | Cron Senin & Kamis (statistik, retensi DB, bersihkan dokumen, email) | Cron dilewati (tidak gagal) |
| **SMTP** (mis. Gmail + App Password) | Opsional | Email laporan cron | Isi `NUXT_SMTP_ENABLED=false`: cron tidak menjalankan apa pun |
| **Google Drive API** (OAuth akun penyimpanan) | Opsional | Kirim dokumen di chat (maks 50 MB) + rilis APK | Kirim dokumen menampilkan "belum dikonfigurasi" |
| **Firebase (FCM)** | Opsional | Push notification Android saat aplikasi ditutup | Tidak ada notifikasi saat aplikasi ditutup |
| **Android SDK + JDK 17** | Opsional | Build APK | Hanya versi web |

### Langkah

1. **Supabase**
   - Buat proyek, lalu jalankan semua file `supabase/migrations/*.sql` **berurutan sesuai nama file**
     (SQL Editor, atau `psql` dengan `SUPABASE_DB_*` dari `web/.env`).
   - Authentication → URL Configuration: isi *Site URL* dengan domain web, dan tambahkan
     `https://<domain>/reset-password` serta `https://<domain>/login` ke *Redirect URLs*
     (tautan verifikasi email dan reset password).
   - Tanpa SMTP di Supabase, email verifikasi terbatas; untuk masa uji bisa `NUXT_AUTH_SKIP_EMAIL_CONFIRM=true`.
2. **Web lokal**
   ```bash
   cd web && cp .env.example .env    # isi bagian WAJIB
   npm install && npm run dev        # http://localhost:3000
   npm test && npm run build
   ```
3. **Vercel**
   - Import repo, **Root Directory: `web`**, framework Nuxt.
   - Salin semua variabel dari `web/.env` ke Environment Variables (Production).
   - Setiap push ke `main` otomatis deploy.
4. **Cron (opsional)** — di GitHub repo → Settings → Secrets → Actions:
   - `CRON_SECRET` = sama dengan `NUXT_CRON_SECRET`
   - `SERU24_URL` = domain web, bila bukan `https://seru24.vercel.app`
   - Jadwal: `.github/workflows/daily-stats-cron.yml` (Senin & Kamis 01:00 UTC). Tanpa `CRON_SECRET` workflow dilewati.
5. **Android (opsional)** — lihat bagian berikut. Isi `mobile/.env` (`API_BASE_URL` = domain web).

### Test dan SonarQube

- **Web:** semua test ada di `web/test/` dengan struktur folder sama seperti kode yang diuji (`web/test/shared` untuk
  `web/shared`, `web/test/server/utils` untuk `web/server/utils`). Jalankan `npm test` atau `npm run test:coverage`
  (menulis `web/coverage/lcov.info`).
- **Mobile:** test ada di `mobile/__tests__/`. Jalankan `npx jest` atau `npx jest --coverage` di `mobile/`.
- **SonarQube:** `sonar-project.properties` di root memetakan sumber (`sonar.sources`) dan test (`sonar.tests`) web dan mobile.
  Buat laporan coverage dulu, lalu jalankan `sonar-scanner` dari root repo dengan `SONAR_TOKEN` di environment.

### Rahasia yang harus disimpan sendiri (tidak ada di repo)

- `web/.env` (service role key, kunci transport, SMTP, Google Drive, FCM)
- `mobile/.env`
- `mobile/android/app/seru24-release.keystore` + `mobile/android/keystore.properties` — **wajib dicadangkan**;
  tanpa kunci yang sama, pembaruan APK tidak bisa dipasang di atas versi lama.
- `mobile/android/app/google-services.json` (bila memakai FCM)

## Mobile (Android)

```powershell
cd mobile
copy .env.example .env    # isi SUPABASE_URL, SUPABASE_ANON_KEY, API_BASE_URL
npm install
.\build.ps1               # APK rilis arm64 -> mobile\seru24-<versi>.apk (naikkan versi otomatis)
.\build.ps1 -Emulator     # APK x86_64 untuk emulator Android Studio
cd ..; .\release_apk.ps1  # build + unggah ke Google Drive (butuh NUXT_GDRIVE_* di web/.env)
```

- Butuh Android SDK dan JDK 17 (`android/gradle.properties`); minimal Android 10.
- Kunci rilis: buat sekali dengan `keytool -genkeypair -v -keystore android/app/seru24-release.keystore -alias seru24 -keyalg RSA -keysize 2048 -validity 10000`,
  lalu `android/keystore.properties` berisi `storeFile`, `storePassword`, `keyAlias`, `keyPassword`.
- `src/env.ts` dibuat dari `mobile/.env` oleh `scripts/gen-env.js` (hanya nilai publik; ikut masuk APK).
- Kunci chat dan penanda perangkat disimpan di Android Keystore (`react-native-keychain`).
- Push notification: taruh `google-services.json` dari Firebase di `android/app/` (tanpa file ini build tetap jalan).

## Backup dan pindah database

```powershell
.\get_dump_db.ps1                                      # backup\<waktu>\ dari web\.env (SUPABASE_DB_*)
.\get_restore_dump_db.ps1 -EnvFile target.env -Check   # uji di proyek baru lalu ROLLBACK
.\get_restore_dump_db.ps1 -EnvFile target.env          # pulihkan (minta konfirmasi "YA")
```

- Backup berisi struktur seru24 + public, semua data (termasuk akun `auth`), trigger di `auth.users`,
  policy `realtime.messages`, dan job pg_cron. Pengaturan proyek (URL auth, SMTP, kunci API) tidak ikut.
- Target harus proyek Supabase **baru** (belum ada schema seru24); `target.env` cukup berisi `SUPABASE_DB_*`
  proyek baru (Session pooler, port 5432). Semua dijalankan dalam satu transaksi: gagal berarti tidak ada yang berubah.
- `pg_dump` dipilih otomatis dari `C:\Program Files\PostgreSQL\<versi>` (versi >= server).
- Folder `backup/` berisi data pribadi dan di-`.gitignore`; jangan dibagikan.
- Setelah restore: ganti URL/kunci Supabase di `web/.env`, Vercel, dan `mobile/.env` (lalu rilis APK baru);
  semua pengguna login ulang.

## Pemantauan dan beban di tier gratis

Latar belakang: pada 2026-12-09 sekitar 03:14 UTC database Supabase (tier gratis) berhenti merespons sekitar 3 jam. Log Postgres dan metrik sama-sama berhenti tanpa lonjakan CPU/RAM sebelumnya (kemungkinan masalah di sisi infrastruktur, bukan beban aplikasi). Selama itu halaman web tetap 200, tetapi login dan reset password gagal ("Terjadi kesalahan server", "Query read timeout"). **Restart project** (Dashboard > Project Settings > General) memulihkannya, tanpa mengubah data atau sandi.

- **`GET /api/health`** (publik, tanpa login): `200 {"ok":true}` bila database menjawab, `503 {"ok":false}` bila tidak menjawab dalam 5 detik. Hasilnya di-cache 30 detik supaya monitor tidak menambah beban database. Kegagalan tidak ditulis ke `system_logs`. Kode: `web/server/api/health.get.ts`, `web/server/utils/health.ts`. Monitor ke halaman biasa **tidak** melihat gangguan database; pakai endpoint ini.
- **Alert uptime (dikerjakan sendiri, di luar repo):** buat monitor HTTP(s) di UptimeRobot (gratis) ke `https://seru24.vercel.app/api/health`, interval 5 menit, notifikasi email. Kalau alert datang, restart project di Supabase.
- **Cron pengirim pesan terjadwal** (`seru24_dispatch_scheduled`): tiap **2 menit** (sebelumnya tiap menit) agar koneksi baru pg_cron berkurang separuh. Akibatnya pesan terjadwal bisa terkirim terlambat sampai sekitar 2 menit. Job harian `seru24_prune_cron_history` (00:50 UTC) menghapus riwayat `cron.job_run_details` lebih dari 2 hari. Migrasi `20261209100000_seru24_dispatch_cron_ringan.sql`: **sudah dijalankan** (2026-12-09); dry run baca-saja: `supabase/scripts/dry_run_dispatch_cron_ringan.sql`. Migrasi memakai kutip biasa, bukan `$job$...$job$`, karena sebagian klien SQL (mis. HeidiSQL) memotong di setiap `;`. Untuk kembali ke tiap menit, ganti `'*/2 * * * *'` menjadi `'* * * * *'` lalu jalankan ulang bagian itu.
- **Log server:** baris `[seru24] ...` selalu ditulis ke console (Vercel Logs) lebih dulu; penulisan ke `system_logs` dibatasi 3 detik (`LOG_WRITE_TIMEOUT_MS` di `web/server/utils/logger.ts`) sehingga database yang hang tidak menahan respons ke pengguna. Kode log yang tampil di layar error bisa dicari di Vercel Logs walau `system_logs` tidak terisi.
- **Pesan error aplikasi:** jawaban 5xx tanpa pesan khusus (500 umum, 502/503/504 dari gateway) tampil sebagai "Server sedang gangguan, coba lagi sebentar." beserta kode log bila ada; pesan khusus dari server tetap tampil apa adanya (`errorMessage` di `web/shared/secure-fetch-core.ts`).

## Gulir layar chat dan grup (Android)

Daftar chat 1-ke-1 terbalik (`inverted`), jadi offset 0 selalu pesan terbaru. Daftar grup tidak terbalik: `GroupScreen` menggulir ke bawah memakai tinggi isi asli dari tata letak (`onContentSizeChange` dan `onLayout`), selama pembaca berada di bawah (`stickRef`), supaya gambar yang baru selesai dimuat tidak membuat pesan terakhir tertinggal. Saat keyboard muncul, `src/lib/useKeyboardStick.ts` menggulir ulang ke pesan terakhir bila pembaca sedang di bawah (dipakai `ChatScreen` dan `GroupScreen`; test: `mobile/__tests__/useKeyboardStick.test.ts`).

## Grup chat (status)

Rancangan lengkap: [doc/group.md](doc/group.md).

- **Migrasi (berurutan, dijalankan manual oleh pemilik proyek):**
  1. `20261130100000_seru24_groups.sql`, `20261130110000_seru24_group_client_id.sql`, `20261130120000_seru24_group_offline_column_fix.sql`: sudah dijalankan.
  2. `20261130130000_seru24_group_receipts_push.sql`: sudah dijalankan. Menambah `seru24_group_read_seqs` (centang dua), siaran `read` untuk grup di `seru24_mark_read`, dan target push grup di `seru24_push_targets_for_message` (endpoint `/api/push/notify` tidak berubah). Jangan jalankan `20261120100000_seru24_offline_sent_at.sql` sesudahnya tanpa mengulang bagian 4 migrasi grup: file itu menimpa `broadcast_message` dan `seru24_get_messages`.
  3. `20261130140000_seru24_group_files.sql`: sudah dijalankan. `seru24_file_begin` mengenal grup (keanggotaan, bukan lawan bicara) dan `seru24_send_group_message` menerima `p_kind` ('text' | 'file') + `p_attachment_id` (fungsi lama di-drop lalu dibuat ulang, hak akses diberikan lagi). Endpoint Nitro `/api/files/*` tidak berubah.
  4. `20261130150000_seru24_signup_ip_limit.sql`: sudah dijalankan. Batas pendaftaran **3 akun per 24 jam per IP** (jendela bergulir). Tabel `seru24.signup_ip_log` menyimpan HMAC IP (bukan IP mentah; IPv6 per /64), dihapus setelah 7 hari; fungsi `seru24_signup_ip_reserve/release` hanya untuk `service_role` dan dipanggil `/api/auth/register` (slot dilepas bila pendaftaran ditolak). Sebelum migrasi dijalankan, server melewati pembatas dengan peringatan di log (hanya bila fungsinya belum ada); setelah itu berlaku penuh. Bukan bagian grup, tapi memakai urutan migrasi yang sama.
  5. `20261130160000_seru24_group_scheduled.sql`: sudah dijalankan. Pesan terjadwal untuk grup memakai tabel `scheduled_messages` yang sama (kolom baru `key_epoch`, `recipient_key_version` boleh kosong), RPC baru `seru24_schedule_group_message` dan `seru24_list_group_scheduled`, dan `seru24.dispatch_scheduled_messages` ditulis ulang dengan cabang grup (chat 1-ke-1 tidak berubah; pg_cron dari migrasi lama tetap dipakai). Pesan dienkripsi dengan group key epoch saat dijadwalkan; bila epoch berganti sebelum waktu kirim, jadwal ditandai gagal (`stale_epoch`) dan pengirim menjadwalkan ulang. Tanpa migrasi ini tombol ⏰ di grup menjawab "Gagal menjadwalkan pesan"; fitur lain tidak terpengaruh.
  6. `20261207100000_seru24_login_throttle_audit.sql`: sudah dijalankan. Penundaan login per akun yang berlaku global (100 kegagalan / 15 menit, tabel `seru24.login_failures` berisi HMAC email, bukan email) dan jejak audit nilai lama -> baru (`seru24.audit_log`, trigger di profil, kunci publik, perangkat, keanggotaan grup, admin; retensi 180 hari lewat pg_cron). Bukan bagian grup. Lihat [doc/keamanan-api.md](doc/keamanan-api.md); pemeriksaan hanya-baca: `supabase/scripts/audit_security.sql`.
  7. `20261207110000_seru24_device_management.sql`: sudah dijalankan. Halaman "Perangkat saya" (menu akun di web dan Android): `seru24_list_devices`, `seru24_revoke_device`, `seru24_revoke_other_devices`, dan `seru24_register_device` yang hanya mengizinkan lagi perangkat yang dicabut setelah login dengan password. Tanpa migrasi ini halamannya menampilkan "Daftar perangkat belum tersedia".
  8. `20261207120000_seru24_security_alerts.sql`: sudah dijalankan. Kunci global email darurat keamanan (`seru24_security_alert_claim`, hanya `service_role`): satu jenis peringatan paling banyak sekali per jam.
  9. `20261207130000_seru24_scheduled_files.sql`: sudah dijalankan (setelah nomor 5). Pesan terjadwal berisi dokumen dan pesan suara (1-ke-1 dan grup): kolom `kind` + `attachment_id` di `scheduled_messages`, `p_kind`/`p_attachment_id` di kedua RPC jadwal (signature berubah, hak akses diberikan lagi), kolom `kind` di daftar jadwal, dispatcher memakai `kind`/lampiran, dan pembersihan file tidak menyentuh lampiran milik jadwal tertunda. Tanpa migrasi ini jadwal file menjawab "Jadwal dokumen dan pesan suara belum tersedia" (file yang sudah terunggah langsung dihapus); jadwal teks tetap jalan.
- **Kode (hanya web Nuxt dan mobile React Native; jangan sentuh `mobile-rust/`):**
  - `web/shared/group-crypto.ts`: envelope (X25519 + HKDF + AES-256-GCM), `key_check` (HMAC-SHA256), kunci pesan dan nama per epoch.
  - `web/shared/group-core.ts`: orkestrasi grup (buat, buka envelope + cek `key_check`, undang, keluarkan + rotasi, link undangan, ganti nama).
  - `web/shared/group-chat-core.ts`: pengendali percakapan yang dipakai bersama web dan mobile (cache lokal, pesan lama, sinkron, kirim, balas, hapus, pin, cari, centang baca). Layar hanya menampilkan snapshot-nya.
  - Web: `utils/groups.ts`, `utils/groupChat.ts`, halaman `pages/grup/baru.vue`, `[id].vue`, `gabung.vue`, daftar grup di `pages/chats/index.vue`. Notifikasi web memilih rute lewat `conversationPath` (grup punya `key_epoch`).
  - Mobile: `groups` di `src/lib/core.ts`, `src/lib/groupChat.ts`, `screens/NewGroupScreen.tsx` (termasuk tempel link undangan), `screens/GroupScreen.tsx`, daftar grup di `ChatListScreen.tsx`.
  - Lampiran: `web/shared/draft-core.ts` (draf), `app/utils/draft.ts` + `app/components/FileCard.vue` (web), `src/lib/draft.ts` + `src/components/FileCard.tsx` (mobile); pesan `kind 'file'` membawa kunci file di dalam ciphertext grup, sama seperti chat 1-ke-1.
  - Suara, gambar, jadwal, seret-lepas: `web/app/utils/voiceRecorder.ts`, `voicePlayer.ts`, `fileDrop.ts`, komponen `VoiceBubble.vue`, `ImagePreview.vue`, `ScheduleDialog.vue`, `DropOverlay.vue` (web) dan `VoiceBubble.tsx`, `ImagePreview.tsx` + `ScheduleSheet.tsx` yang sudah ada (mobile). Pratinjau gambar hanya raster aman (tanpa SVG) maksimal 8 MiB; di mobile hasil dekripsi disimpan sementara di cache privat dan dihapus saat layar ditutup lewat method native `deleteCached` (hanya boleh menghapus di folder cache `voice`). Web merekam dan memutar pesan suara, mobile hanya memutar (sama seperti chat 1-ke-1).
  - TOFU anggota: `changedMemberKeys`/`trustMemberKey` di `group-core.ts`, catatan yang sama dengan chat 1-ke-1 (`seru24:tofu:<saya>:<pengguna>`). Kunci anggota yang berubah memblokir undang dan rotasi kunci sampai dipercayai, dan ditandai di layar.
  - Status online/mengetik: `web/shared/group-presence-core.ts` (channel Realtime `conv:<id>` yang sama dengan chat 1-ke-1; policy memakai `is_member`, tanpa perubahan server).
  - Link undangan: web menyimpan `/grup/gabung#token` di `sessionStorage` selama login (`middleware/auth.global.ts`, hanya path itu yang dipulihkan); mobile punya intent filter `https://seru24.vercel.app/grup/gabung` dan `App.tsx` mengisi kolom tempel. Tanpa `assetlinks.json` Android menanyakan aplikasi mana yang dipakai membuka link (belum otomatis).
  - Offline: group key terverifikasi disimpan lewat `keyCache` (`GroupKeyCache` di `group-core.ts`): Keychain/Keystore di mobile (satu entri per akun, dihapus saat keluar akun), IndexedDB ber-wrap key di web (store `group_keys`, DB versi 2). Daftar grup, judul, dan anggota juga di-cache di mobile.
  - Tes: `web/test/shared/group-crypto.test.ts`, `group-core.test.ts`, `group-chat-core.test.ts`.
- **Sudah sama dengan chat 1-ke-1:** teks E2EE, muat pesan lama, cache lokal terenkripsi (tampil dari cache saat offline), balas, hapus pesan sendiri, pin, cari di perangkat, pemisah hari, centang baca, push, bersihkan riwayat lokal, laporkan anggota, pratinjau pesan terakhir di daftar chat, draf pesan (mobile: secure storage, web: sessionStorage), pesan lama terbaca tanpa jaringan (kunci grup tersimpan di perangkat), lampiran file/dokumen (setelah migrasi 140000; belum diuji ujung ke ujung), pesan suara dari mobile (tombol 🎤 di GroupScreen), dan antrean kirim teks saat offline di mobile (sudah dicoba di emulator 2026-12-09: pesan menunggu sinyal, lalu terkirim otomatis dengan jam asli).
- **Belum sama (urutan yang disarankan):**
  1. File/foto/suara saat offline belum diantrekan (unggahannya butuh jaringan): tombol 📎 dan 🎤 dinonaktifkan saat offline, hanya teks yang diantrekan (`queueGroupMessage` di `mobile/src/lib/outbox.ts`). Pesan antrean yang ditolak karena kunci grup berganti dienkripsi ulang dan dikirim sekali lagi.
  2. `assetlinks.json` supaya link undangan langsung membuka aplikasi (butuh sidik jari SHA-256 sertifikat penandatangan APK).
- **Belum diuji di database:** migrasi grup belum pernah lolos dry run lokal (lihat "Dry run migrasi" di bawah). Yang sudah dites: kripto dan pengendali dengan server palsu di memori (`npm test` web: 358 lolos, `npx jest` mobile: 60 lolos, `npm run build` web sukses). Layar grup mobile sudah dijalankan di emulator (kirim, pin, balas, draf, laporkan, offline); web dan lampiran file belum dijalankan.

## Alur kerja

- Setiap perubahan: jalankan `npm test` dan `npm run build` di `web/` (dan `npx jest` di `mobile/` bila menyentuh mobile).
- **Jika test dan build berhasil, langsung commit dan push ke `main`** (tanpa menunggu konfirmasi); Vercel deploy otomatis.
- Jika test atau build gagal: jangan commit; perbaiki dulu.
- Migrasi SQL di `supabase/migrations/` dijalankan berurutan sesuai nama file, hanya dengan izin pemilik proyek.
- **Dry run migrasi (rencana, belum dilakukan):** sebelum memberi SQL baru ke pemilik proyek, uji dulu di Postgres lokal sekali pakai, bukan di database live. Postgres 16 sudah ada di `C:\Program Files\PostgreSQL\16`.
  1. `initdb` cluster sementara di folder temp (port acak, `--auth=trust`), buat database kosong.
  2. Buat stub Supabase: role `anon`/`authenticated`/`service_role`, schema `extensions` (citext, pgcrypto), `auth.users` + `auth.uid()` (baca `request.jwt.claim.sub`), `realtime.send`/`realtime.messages`/`realtime.topic()`, dan `cron.schedule`/`cron.unschedule`/`cron.job`.
  3. Jalankan semua migrasi berurutan dengan `psql -v ON_ERROR_STOP=1`; lewati baris `create extension pg_cron`. Migrasi baru dijalankan terakhir.
  4. Uji alur utamanya dengan `set_config('request.jwt.claim.sub', ...)` dan `request.headers` (`x-visitor-key`), lalu hapus cluster sementaranya.
  Alasan: error seperti "cannot change return type of existing function" baru ketahuan setelah SQL dijalankan di database asli. Docker Desktop di mesin ini sering tidak aktif, jadi pakai Postgres lokal.
- Rilis Android: `.\release_apk.ps1`; aplikasi versi lama menampilkan banner "Versi baru" dan bisa memperbarui langsung.
