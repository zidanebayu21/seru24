# Rancangan Grup Chat seru24

Status: **migrasi sudah ditulis** di `supabase/migrations/20261130100000_seru24_groups.sql`, **belum dijalankan** (dijalankan manual oleh pemilik proyek). Klien (Rust/web/mobile) belum dikerjakan. Melanjutkan [database.md](database.md).

Yang belum didukung grup di migrasi ini: lampiran/file, pesan terjadwal, push notifikasi, tanda terbaca, dan `group_events`. Pesan grup hanya `kind = 'text'`.

Prinsip: isi pesan grup tetap terenkripsi end-to-end. Server menyimpan group key hanya dalam bentuk terbungkus, tidak pernah melihat bentuk polosnya, dan tidak pernah memegang kunci pembukanya.

## Dari saran awal ke rancangan ini

Saran awal: group key disimpan di DB dalam bentuk terenkripsi, kunci pengenkripsinya (K) di-hash, lalu admin harus mencocokkan hash dulu sebelum bisa membagikan group key ke orang yang diundang.

| Bagian saran awal | Masalah | Pengganti |
|---|---|---|
| Group key terenkripsi disimpan di DB | Sudah benar | Tetap, tetapi dibungkus **per anggota** (`group_key_envelopes`), bukan satu salinan untuk semua |
| Satu kunci K untuk membuka group key | Semua admin memegang K yang sama; admin yang dikeluarkan tetap tahu K | Tidak ada K bersama. Kunci pembungkus = ECDH X25519 antara pembungkus dan penerima, sama seperti chat 1-ke-1 |
| Hash K disimpan di DB, dicocokkan saat invite | Kalau dicek di server, server harus menerima K, sehingga server bisa membuka group key dan membaca semua pesan. Kalau K berupa password, hash di DB bisa di-brute-force offline | `key_check` = HMAC dari group key, dicocokkan **di perangkat admin**. Server hanya menyimpan, tidak mencocokkan |
| "Admin" ditentukan oleh siapa yang tahu K | Pengetahuan kunci dipakai sebagai hak akses | Hak invite ditentukan `conversation_members.role` yang dicek RPC/RLS. Kripto menjaga kerahasiaan, RLS menjaga akses |

Jadi ide "cocokkan dulu baru bagikan" tetap ada, hanya pindah tempat: pencocokan terjadi di HP/browser admin, dan yang dicocokkan adalah `key_check`, bukan hash dari kunci yang harus dikirim ke server.

## Desain kunci

### Istilah

- **Group key**: 32 byte acak, dibuat di perangkat (CSPRNG). Satu group key per **epoch**.
- **Epoch** (`key_epoch`): nomor generasi group key. Naik setiap kali ada anggota keluar/dikeluarkan atau rotasi manual.
- **Envelope**: group key yang dienkripsi untuk satu anggota tertentu.
- **`key_check`**: penanda untuk memastikan group key hasil buka envelope adalah group key yang benar untuk epoch tersebut.

### Rumus

Semua primitif sama dengan chat 1-ke-1 (`seru24-core/src/crypto.rs`), tidak ada library baru.

1. Membungkus group key untuk anggota B oleh A:
   - `shared = X25519(privat_A, publik_B)` (RFC 7748)
   - `wrap_key = HKDF-SHA256(shared, salt = conversation_id, info = "seru24/v1/group-wrap" | key_epoch | versi kunci A | versi kunci B)` (RFC 5869)
   - `wrapped_key = AES-256-GCM(wrap_key, group_key, nonce acak 12 byte, AAD = conversation_id | key_epoch | member_id)` (NIST SP 800-38D)
2. Penanda kunci:
   - `key_check = HMAC-SHA256(group_key, "seru24/v1/group-key-check" | conversation_id | key_epoch)` (RFC 2104)
   - Tidak membocorkan group key, karena group key 256 bit acak dan tidak bisa ditebak dari HMAC-nya.
3. Enkripsi pesan grup:
   - `msg_key = HKDF-SHA256(group_key, salt = conversation_id, info = "seru24/v1/group-msg" | key_epoch)`
   - AES-256-GCM, nonce acak 12 byte per pesan.
   - AAD = `conversation_id | sender_id | client_msg_id | kind | key_epoch`, supaya ciphertext tidak bisa dipindah ke grup, pengirim, atau epoch lain.
   - Batas aman nonce acak 2^32 pesan per kunci; epoch dirotasi jauh sebelum itu.
4. Media: sama seperti chat 1-ke-1. Kunci file acak 32 byte ikut di dalam isi pesan yang dienkripsi `msg_key`.

### Siapa boleh apa

| Aksi | Syarat server (RPC + RLS) | Syarat kripto (di klien) |
|---|---|---|
| Kirim/baca pesan | Anggota aktif | Punya envelope epoch aktif |
| Undang anggota | `role in ('owner','admin')` | Envelope milik admin terbuka dan `key_check` cocok |
| Keluarkan anggota | `role in ('owner','admin')`, tidak bisa mengeluarkan `owner` | Membuat group key epoch baru untuk sisa anggota |
| Ubah peran | `role = 'owner'` | - |
| Ubah nama/avatar grup | `role in ('owner','admin')` | Nama dienkripsi group key epoch aktif |

## Alur

### 1. Buat grup

1. Klien pembuat membuat `conversation_id` (UUID v4 dari CSPRNG; server menolak bila sudah ada), group key epoch 1, `key_check`, dan nama grup terenkripsi. Id dibuat klien karena menjadi salt HKDF envelope dan masuk AAD (migrasi `20261130110000_seru24_group_client_id.sql`).
2. Klien mengambil kunci publik semua anggota awal (`user_keys`, versi aktif), lalu membuat envelope untuk masing-masing, termasuk dirinya sendiri.
3. RPC `create_group` menyimpan `conversations`, `group_info`, `conversation_members`, `group_key_epochs`, dan semua envelope dalam **satu transaksi**. Pembuat menjadi `owner`.

### 2. Undang anggota langsung

1. Admin mengambil envelope miliknya untuk epoch aktif, membukanya, lalu menghitung `key_check` dan mencocokkannya dengan `group_key_epochs.key_check`.
   - Tidak cocok: hentikan dan tampilkan peringatan (envelope rusak atau diganti).
2. Admin mengambil kunci publik orang yang diundang, membuat envelope untuknya.
3. RPC `add_group_member(conversation_id, user_id, envelope)`:
   - cek peran admin, cek `user_blocks` dua arah, cek `max_members`, cek `key_epoch` envelope = epoch aktif;
   - menyisipkan baris anggota dan envelope dalam satu transaksi, sehingga tidak pernah ada anggota tanpa kunci.

### 3. Undang lewat link

1. Admin membuat token acak 32 byte. Link berbentuk `https://.../join#<token>`. Token ditaruh di fragment (`#`) supaya tidak tercatat di log server/proxy.
2. Server hanya menyimpan `token_hash = SHA-256(token)` di `group_invites`. SHA-256 biasa cukup karena token acak 256 bit, bukan password.
3. Penerima memanggil `join_group_via_invite(token)`. Server meng-hash token, mengecek masa berlaku, `max_uses`, `revoked_at`, lalu membuat baris `group_join_requests` berstatus `pending`.
4. Saat ada admin online, klien admin melihat permintaan (`list_group_join_requests`), lalu menjalankan langkah 2.1 sampai 2.3 melalui `add_group_member`. RPC itu otomatis mengubah permintaan `pending` menjadi `approved` dan menaikkan `use_count` undangan. Admin bisa menolak lewat `reject_group_join`; pemohon yang ditolak tidak bisa mengajukan lagi.
5. Respons `join_group_via_invite` sengaja generik (`invalid_invite`) untuk token salah, kedaluwarsa, dicabut, atau habis; dibatasi 10 percobaan per jam per akun.

Lewat link, anggota baru tetap butuh admin online, karena hanya pemegang group key yang bisa membuat envelope.

### 4. Anggota keluar atau dikeluarkan (rotasi kunci)

**Dikeluarkan** (`remove_group_member`): admin membuat group key baru (epoch `+1`, `key_check` baru) dan envelope untuk **semua anggota yang tersisa**, lalu mengirim semuanya bersama permintaan keluarkan. Server menjalankan pengeluaran dan rotasi dalam **satu transaksi**, sehingga tidak ada keadaan "sudah dikeluarkan tapi kunci belum diganti". Owner bisa mengeluarkan siapa pun selain dirinya; admin hanya bisa mengeluarkan `member`.

**Keluar sendiri** (`leave_group`): anggota yang keluar tidak dipercaya membuat kunci baru. Server menandai `conversations.rotation_needed = true`; klien admin yang melihat tanda itu memanggil `rotate_group_key` (alasan `leave`). Owner tidak bisa keluar sebelum memindahkan kepemilikan (`set_group_member_role` dengan `owner`), kecuali ia anggota terakhir (grup dihapus).

**Aturan `rotate_group_key` / `apply_group_rotation`:**
- `new_epoch` wajib = `conversations.key_epoch + 1` (baris percakapan dikunci `for update`, mencegah dua admin merotasi bersamaan);
- himpunan `member_id` di `envelopes` wajib sama persis dengan anggota aktif, tanpa duplikat;
- setiap versi kunci pembungkus/penerima wajib masih berlaku (`key_valid`).

Anggota yang keluar/dikeluarkan langsung kehilangan akses ke pesan lewat RPC (`group_role` null) dan envelope-nya dihapus. Rotasi menutup celah bila data server bocor atau ia menyimpan group key lama. Nama grup tidak dienkripsi ulang saat rotasi: `group_info.name_epoch` menunjuk epoch yang dipakai, dan anggota tersisa masih memegang envelope epoch lama.

### 5. Riwayat untuk anggota baru

Anggota baru hanya menerima envelope epoch aktif, sehingga hanya bisa membaca pesan sejak epoch tersebut (`joined_epoch`). Pesan lama tidak dibagikan. Kalau nanti dibutuhkan, admin bisa membungkus epoch lama juga, tetapi ini keputusan produk, bukan bawaan.

### 6. Anggota merotasi kunci pribadinya

Bila anggota membuat `user_keys.key_version` baru, kliennya membuka envelope lama dengan kunci lama, lalu membungkus ulang untuk dirinya sendiri dengan kunci baru (RPC `rewrap_own_group_keys`). Tidak perlu admin.

## Tabel

### Perubahan `conversations`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `kind` | varchar(6) default `'direct'` check in (`direct`,`group`) | baru |
| `key_epoch` | int default 0 | baru; epoch group key aktif, 0 untuk direct |
| `rotation_needed` | boolean default false | baru; true setelah ada yang keluar sendiri, sampai admin merotasi |
| `direct_key` | varchar(73) **null** unique | sebelumnya not null; check: wajib terisi bila `direct`, wajib null bila `group` |

### Perubahan `conversation_members`

Aturan "tepat 2 baris per percakapan" hanya berlaku untuk `kind = 'direct'`.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `role` | varchar(6) default `'member'` check in (`owner`,`admin`,`member`) | baru; direct selalu `member` |
| `added_by` | uuid null FK `profiles(id)` on delete set null | baru |
| `joined_epoch` | int default 0 | baru; epoch saat bergabung |

Unique parsial: tepat satu `owner` per grup (`unique (conversation_id) where role = 'owner'`).

### Perubahan `messages`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `key_epoch` | int null | baru; wajib untuk grup |
| `recipient_key_version` | smallint **null** | sebelumnya not null; wajib untuk direct, null untuk grup |

Kecocokan dengan `conversations.kind` dijaga RPC kirim pesan (check constraint tidak bisa membaca tabel lain).

### `group_info` (baru)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `conversation_id` | uuid PK FK on delete cascade | |
| `name_ciphertext` | varchar(512) not null | nama grup terenkripsi `msg_key` epoch `name_epoch` |
| `name_nonce` | varchar(16) not null | 12 byte, base64 |
| `name_epoch` | int not null | epoch yang dipakai mengenkripsi nama; tidak berubah saat rotasi |
| `avatar_path` | varchar(128) null | blob terenkripsi seperti lampiran |
| `created_by` | uuid null FK `profiles(id)` on delete set null | |
| `max_members` | smallint default 256 check between 3 and 1024 | |
| `updated_at` | timestamptz default `now()` | |

### `group_key_epochs` (baru)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `conversation_id` | uuid FK on delete cascade | |
| `key_epoch` | int not null | |
| `key_check` | varchar(44) not null | HMAC-SHA256, base64 |
| `created_by` | uuid null FK `profiles(id)` on delete set null | |
| `reason` | varchar(8) check in (`create`,`remove`,`leave`,`manual`) | |
| `created_at` | timestamptz default `now()` | |

PK `(conversation_id, key_epoch)`.

### `group_key_envelopes` (baru)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `conversation_id` | uuid not null | |
| `key_epoch` | int not null | FK ke `group_key_epochs` on delete cascade |
| `member_id` | uuid not null | FK `(conversation_id, member_id)` ke `conversation_members` on delete cascade |
| `wrapped_key` | varchar(64) not null | 32 byte kunci + 16 byte tag, base64 |
| `nonce` | varchar(16) not null | 12 byte, base64 |
| `wrapped_by` | uuid null FK `profiles(id)` on delete set null | penerima perlu kunci publik pembungkus |
| `sender_key_version` | smallint not null | versi kunci `wrapped_by` |
| `recipient_key_version` | smallint not null | versi kunci `member_id` |
| `created_at` | timestamptz default `now()` | |

PK `(conversation_id, key_epoch, member_id)`.

### `group_invites` (baru)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid FK on delete cascade | |
| `token_hash` | varchar(64) unique not null | SHA-256 hex; token asli hanya di link |
| `created_by` | uuid null FK `profiles(id)` on delete set null | |
| `expires_at` | timestamptz not null | maksimal 7 hari |
| `max_uses` | smallint null check between 1 and 1000 | null = tanpa batas sampai kedaluwarsa |
| `use_count` | smallint default 0 | |
| `revoked_at` | timestamptz null | |
| `created_at` | timestamptz default `now()` | |

### `group_join_requests` (baru)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `conversation_id` | uuid FK on delete cascade | |
| `user_id` | uuid FK `profiles(id)` on delete cascade | |
| `invite_id` | uuid null FK `group_invites(id)` on delete set null | |
| `status` | varchar(8) default `'pending'` check in (`pending`,`approved`,`rejected`) | |
| `decided_by` | uuid null FK `profiles(id)` on delete set null | |
| `created_at` | timestamptz default `now()` | |

PK `(conversation_id, user_id)`.

### `group_events` (belum dibuat)

Catatan "A menambahkan B" di dalam chat ditunda. Sementara itu klien memuat ulang daftar anggota saat menerima event realtime `group_update`.

## Fungsi (RPC)

Semua `security definer`, `search_path` dikunci, memakai `auth.uid()`, dan dibatasi `rate_limits`. Prefix `public.seru24_`. Penolakan dikembalikan sebagai `{ok:false, code}`, bukan exception.

| RPC | Isi |
|---|---|
| `create_group(name_ct, name_nonce, key_check, envelopes)` | buat grup, anggota awal, epoch 1, envelope; satu transaksi |
| `list_groups`, `get_group_members` | daftar grup milik pemanggil; anggota grup |
| `get_group_envelopes(conversation_id)` | semua envelope milik pemanggil + `key_check` per epoch |
| `get_group_member_keys(conversation_id)` | kunci publik aktif tiap anggota, hanya admin/owner |
| `add_group_member` | undang langsung / setujui permintaan join (alur 2 dan 3) |
| `create_group_invite`, `list_group_invites`, `revoke_group_invite` | kelola link; klien hanya mengirim SHA-256 token |
| `join_group_via_invite(token)`, `list_group_join_requests`, `reject_group_join` | alur 3 |
| `remove_group_member` | keluarkan + rotasi atomik (alur 4) |
| `leave_group` | keluar; set `rotation_needed` (alur 4) |
| `rotate_group_key` | alur 4 |
| `set_group_member_role` | hanya `owner`; `owner` baru = pindah kepemilikan |
| `update_group_info` | ganti nama terenkripsi |
| `rewrap_own_group_keys` | alur 6 |
| `send_group_message`, `get_group_messages` | kirim; baca (hanya `key_epoch >= joined_epoch`) |

Fungsi direct yang disesuaikan agar tidak salah memperlakukan grup: `list_conversations` (hanya `kind = 'direct'`), `get_messages` (hanya direct), `mark_read` (tanpa tanda terbaca untuk grup), dan trigger `broadcast_message` (membawa `key_epoch`). Trigger `messages_kind_guard` memastikan direct tidak membawa `key_epoch` dan grup wajib memakai epoch aktif.

## Kontrol akses

Sama seperti tabel lain di `database.md`: RLS aktif tanpa policy dan hak schema `seru24` dicabut dari client, sehingga **tidak ada akses langsung**. Semua akses lewat RPC di atas.

| Tabel | Siapa yang bisa melihat (lewat RPC) |
|---|---|
| `group_info`, `group_key_epochs` | anggota aktif grup |
| `group_key_envelopes` | hanya `member_id = auth.uid()` |
| `group_invites` | admin/owner; `token_hash` tidak pernah dikembalikan |
| `group_join_requests` | admin/owner (hanya yang `pending`) |

## Batasan yang disadari

| Batasan | Mitigasi |
|---|---|
| Semua anggota memegang group key yang sama, jadi secara kripto anggota bisa membuat ciphertext atas nama anggota lain | `sender_id` diisi server dari `auth.uid()` dan masuk AAD. Server jahat tetap bisa memalsukan; nanti bisa ditambah tanda tangan Ed25519 per pesan |
| Rotasi butuh admin online dan biayanya O(jumlah anggota) envelope | Dibatasi `max_members`; selama belum dirotasi, RPC tetap menolak anggota yang sudah keluar |
| Tidak ada forward secrecy di dalam satu epoch | Sama dengan chat 1-ke-1; rotasi epoch berkala (misal per 1000 pesan atau 7 hari) |
| Server bisa menukar kunci publik anggota saat admin membuat envelope | Sama seperti chat 1-ke-1: simpan kunci publik saat pertama dilihat, peringatkan bila berubah, tampilkan sidik jari |
| Metadata keanggotaan, waktu, ukuran pesan terlihat server | Diterima untuk versi ini |

## Pemetaan OWASP ASVS (4.0.3)

| Kontrol | Penerapan |
|---|---|
| V4.1.1, V4.1.3 (akses ditegakkan di server, least privilege) | `role` dicek di setiap RPC, tabel tertutup untuk client; kepemilikan kunci bukan dasar hak akses |
| V4.2.1 (IDOR) | envelope hanya bisa dibaca pemiliknya; semua RPC cek keanggotaan |
| V6.2.1, V6.2.5 (algoritma teruji) | X25519, HKDF-SHA256, AES-256-GCM, HMAC-SHA256 |
| V6.3.1 (CSPRNG) | group key, nonce, token undangan |
| V6.4.1, V6.4.2 (manajemen kunci, kunci tidak terekspos) | group key tidak pernah polos di server; rotasi per epoch |
| V3.5.2 / OWASP Top 10 A01, A02 | token undangan di fragment URL, hanya hash yang disimpan, kedaluwarsa dan bisa dicabut |

## Langkah berikutnya

Keputusan yang dipakai di migrasi (bisa diubah): `max_members` 256, tanpa `group_events`, anggota baru tidak membaca riwayat lama.

1. Jalankan `supabase/migrations/20261130100000_seru24_groups.sql` (manual, oleh pemilik proyek).
2. Tambah fungsi kripto grup di `seru24-core/src/crypto.rs` (wrap/unwrap envelope, `key_check`, `msg_key`) + test vector, lalu klien web/mobile, lalu UI.
3. Tahap berikutnya: lampiran grup (`seru24_file_*` masih memakai `peer_of`), push notifikasi grup, pesan terjadwal grup.
