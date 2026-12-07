# Keamanan API (/api/*)

Lapisan penjaga di server Nuxt (Nitro) untuk semua permintaan `/api/*`, di atas enkripsi transport
([keamanan-password-transport.md](keamanan-password-transport.md)) dan RLS Supabase. Batas sengaja longgar supaya
pengguna wajar (termasuk yang berbagi IP seluler/CGNAT) tidak tersentuh; hanya permintaan buatan yang tertolak.

```
[1] Path diawali /api/ ?
 └─ YA:
    plugins/api-audit.ts (hook "request", sebelum penjaga)
    ├─ ClientIp        IP asli dari X-Forwarded-For sesuai jumlah proxy tepercaya   ASVS V7.1.4, CWE-348
    ├─ TraceId         UUID buatan server -> header x-request-id + semua baris log   ASVS V7.1.3, CWE-117
    └─ Cache-Control   no-store (handler publik menimpanya sendiri)                  ASVS V8.1.1
    nuxt-security      CSP, HSTS, X-Frame-Options, nosniff (ikut di jawaban penolakan)  ASVS V14.4
    middleware/api-guard.ts
    ├─ HeaderGuard     > 100 header / nilai > 4 KB (cookie 8 KB) / total > 32 KB      -> 431
    │                  header tunggal ganda, Transfer-Encoding + Content-Length       -> 400  RFC 9112 §6.1, CWE-444
    │                  CR/LF/NUL di nilai, nama bukan token                            -> 400  CWE-113
    │                  cookie __Host-seru24_rt ganda (cookie tossing)                  -> 400
    ├─ Route/Method    path tidak dikenal -> 404, metode salah -> 405 + Allow, path ".." / encoding ganda -> 400
    │                                                                               RFC 9110 §15.5.6, CWE-22
    ├─ QueryGuard      > 4 KB / > 50 parameter / nilai > 2 KB                         -> 414
    │                  parameter ganda (HTTP Parameter Pollution), encoding rusak,
    │                  parameter di luar daftar rute                                   -> 400  CWE-235
    └─ BodyGuard       body di rute tanpa body -> 400, Content-Type salah -> 415, Content-Length berlebih -> 413
    handler (defineSecureHandler / defineLoggedHandler)
    ├─ CSRF            Origin sama + Sec-Fetch-Site same-origin (bila dikirim browser)  ASVS V4.2.2, CWE-352
    ├─ Payload         JSON terdekripsi: kunci ganda, kedalaman > 6, > 64 kunci         -> 400  (JSON bomb)
    │                  field di luar daftar endpoint (mass assignment)                 -> 400  ASVS V5.1.2, CWE-915
    ├─ JWT             access token diverifikasi Supabase                              -> 401
    ├─ RateLimiter     login: 1000/menit per pengguna+IP; tanpa login: 120/menit per IP, /api/auth/* 30/menit
    │                  per IP + 20/menit per akun; gagal login 100x / 15 menit per akun -> ditunda (database)
    │                                                                               -> 429  NIST SP 800-63B §5.2.2
    └─ Validasi field  pola ketat per field (email, username, base64, UUID)            -> 400  ASVS V5.1.3
```

## Audit dan log

| Kejadian | Tujuan | Isi |
|---|---|---|
| Setiap permintaan `/api/*` | console (log Vercel) | trace_id, metode, path tanpa query, status, user_id, IP, UA, durasi |
| `security_input_blocked` | `system_logs` channel `security` | alasan + **nama** header/parameter/field, nilainya tidak |
| `security_input_detected` | `system_logs` | pola XSS / SQLi / traversal / command injection di query, UA, referer, dan field teks bebas. Hanya dicatat, tidak ditolak: validasi allowlist sudah menolak input yang salah format (ASVS V5.1.3) |
| `rate_limit_exceeded`, `login_throttled` | `system_logs` | jenis pembatas |
| Perubahan data penting | `seru24.audit_log` (trigger) | nilai lama -> baru untuk profil, kunci publik, perangkat, keanggotaan/peran grup, admin; hanya transaksi yang berhasil |

- Kejadian keamanan ditulis ke database paling banyak **sekali per menit per jenis + IP**, supaya banjir permintaan
  tidak menghabiskan kuota Supabase tier gratis.
- `log-sanitizer.ts`: token, JWT, Bearer, dan rahasia base64 disamarkan penuh; email (`b***@gmail.com`) dan nomor HP
  (`0812****90`) disamarkan sebagian (UU 27/2022 PDP, ASVS V7.1.1, CWE-532).

## Menambah endpoint baru

1. Buat file di `web/server/api/`.
2. Daftarkan di `web/server/utils/api-routes.ts`: metode, query yang diizinkan, jenis body, dan field payload.
   `test/server/utils/api-routes.test.ts` gagal bila ada file rute yang belum terdaftar.

## Pemeriksaan database

`supabase/scripts/audit_security.sql` hanya membaca katalog: tabel tanpa RLS, hak langsung ke anon, fungsi
SECURITY DEFINER tanpa `search_path`, fungsi yang bisa dipanggil anon, dan fungsi khusus server yang terbuka untuk
`authenticated`. Setiap bagian seharusnya mengembalikan 0 baris.
