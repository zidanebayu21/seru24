-- seru24: batas pendaftaran 3 akun per 24 jam per IP.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130140000_seru24_group_files.sql.
--
-- Pembatas laju yang sudah ada (server/utils/rate-limit.ts) hanya di memori per instance serverless, jadi tidak bisa
-- menjamin batas harian yang berlaku global. Batas ini disimpan di database dan dicek endpoint /api/auth/register
-- (satu-satunya jalur pendaftaran; browser dan HP tidak memanggil Supabase Auth langsung).
--
-- Yang disimpan hanya HMAC-SHA256 alamat IP (kunci rahasia server; IPv6 dikelompokkan per /64), bukan IP mentah,
-- dan baris dihapus setelah 7 hari. Jendela 24 jam bergulir (bukan reset tengah malam).
-- Slot dipesan sebelum akun dibuat dan dilepas bila pendaftaran gagal, jadi percobaan yang ditolak (email salah,
-- username dipakai) tidak menghabiskan kuota. Pemesanan di-serialisasi per IP dengan advisory lock (tanpa race).
--
-- Rujukan keamanan (OWASP ASVS 4.0.3):
--  - V11.1.4: anti-automation, pembatasan pembuatan akun massal.
--  - V8.3.4 / V8.3.7: data pribadi (IP) diminimalkan: di-hash dan dibatasi masa simpannya.
--  - V4.1.3: fungsi hanya untuk service_role (dipanggil server setelah memeriksa permintaan), tabel tertutup untuk klien.

begin;

create table seru24.signup_ip_log (
  id         uuid primary key default gen_random_uuid(),
  ip_hash    text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index signup_ip_log_ip_created_idx on seru24.signup_ip_log (ip_hash, created_at);
create index signup_ip_log_created_idx on seru24.signup_ip_log (created_at);

alter table seru24.signup_ip_log enable row level security; -- tanpa policy: klien tidak bisa membaca/menulis
revoke all on seru24.signup_ip_log from public, anon, authenticated;

-- Pesan satu slot pendaftaran. ok=false/code='limit' bila IP ini sudah mendaftar p_limit kali dalam 24 jam terakhir.
create function public.seru24_signup_ip_reserve(p_ip_hash text, p_limit int default 3)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count int;
  v_oldest timestamptz;
  v_id uuid;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit < 1 then
    return jsonb_build_object('ok', false, 'code', 'invalid_input');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 0));
  delete from seru24.signup_ip_log where created_at < now() - interval '7 days';

  select count(*), min(created_at) into v_count, v_oldest
    from seru24.signup_ip_log l
   where l.ip_hash = p_ip_hash and l.created_at > now() - interval '24 hours';

  if v_count >= p_limit then
    return jsonb_build_object('ok', false, 'code', 'limit',
                              'retry_after_seconds',
                              greatest(1, ceil(extract(epoch from (v_oldest + interval '24 hours' - now())))::int));
  end if;

  insert into seru24.signup_ip_log (ip_hash) values (p_ip_hash) returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- Lepas slot (pendaftaran gagal sebelum akun terbentuk).
create function public.seru24_signup_ip_release(p_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from seru24.signup_ip_log where id = p_id;
  return found;
end;
$$;

revoke all on function public.seru24_signup_ip_reserve(text, int) from public, anon, authenticated;
revoke all on function public.seru24_signup_ip_release(uuid) from public, anon, authenticated;
grant execute on function public.seru24_signup_ip_reserve(text, int) to service_role;
grant execute on function public.seru24_signup_ip_release(uuid) to service_role;

commit;
