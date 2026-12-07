-- seru24: penundaan login per akun (global) dan jejak audit perubahan data penting.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130170000_seru24_user_suggest.sql.
-- Sebelum migrasi ini dijalankan, server tetap berjalan: penundaan login dilewati (RPC belum ada) dan audit belum
-- tercatat; tidak ada endpoint yang gagal.
--
-- 1. login_failures: kegagalan login per akun dihitung di database (pembatas di memori hanya per instance
--    serverless). Setelah 100 kegagalan dalam 15 menit, login akun itu ditunda sampai jendela habis; login berhasil
--    mengosongkan hitungan. Kunci = HMAC-SHA256 email/identifier (kunci rahasia server), bukan email mentah.
--    Database hanya ditulis saat login gagal, jadi hemat untuk tier gratis.
-- 2. audit_log: nilai lama -> baru untuk perubahan profil, kunci publik, perangkat, keanggotaan/peran grup, dan admin.
--    Hanya transaksi yang berhasil (trigger AFTER ikut di-rollback bila transaksi gagal). Isi pesan tidak diaudit
--    (ciphertext E2EE, tidak bermakna dan memakan kuota). Kolom yang sering berubah tanpa arti keamanan
--    (last_read_seq, last_seen_at, muted, pinned, archived, updated_at) diabaikan. Disimpan 180 hari.
--
-- Rujukan keamanan:
--  - NIST SP 800-63B §5.2.2 (rate limiting, paling banyak 100 kegagalan berturut-turut); OWASP ASVS 4.0.3 V2.2.1;
--    CWE-307.
--  - OWASP ASVS V7.1.3 / V7.2.2 (kejadian keamanan dan perubahan data tercatat), V7.3.3 (log hanya-tambah, tertutup
--    untuk klien), V8.3.4 / V8.3.7 (minimisasi data: hash, masa simpan); UU 27/2022 (PDP) Pasal 16 ayat (2).
--  - V4.1.3: fungsi RPC hanya untuk service_role, tabel tertutup untuk anon/authenticated.

begin;

-- ---------------------------------------------------------------------------
-- 1. Penundaan login per akun
-- ---------------------------------------------------------------------------
create table seru24.login_failures (
  key_hash      text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  failures      int not null default 0 check (failures >= 0),
  window_start  timestamptz not null default now()
);
create index login_failures_window_idx on seru24.login_failures (window_start);

alter table seru24.login_failures enable row level security; -- tanpa policy: klien tidak bisa membaca/menulis
revoke all on seru24.login_failures from public, anon, authenticated;

-- blocked=true bila kegagalan dalam jendela aktif sudah mencapai p_limit.
create function public.seru24_login_throttle_check(p_key text, p_limit int, p_window_seconds int)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_failures int;
  v_until timestamptz;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or coalesce(p_limit, 0) < 1 or coalesce(p_window_seconds, 0) < 1 then
    return jsonb_build_object('blocked', false, 'failures', 0);
  end if;

  select f.failures, f.window_start + make_interval(secs => p_window_seconds)
    into v_failures, v_until
    from seru24.login_failures f
   where f.key_hash = p_key;

  if v_failures is null or v_until <= now() then
    return jsonb_build_object('blocked', false, 'failures', 0);
  end if;

  return jsonb_build_object(
    'blocked', v_failures >= p_limit,
    'failures', v_failures,
    'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_until - now())))::int)
  );
end;
$$;

-- Tambah satu kegagalan; jendela baru dimulai bila jendela lama sudah habis.
create function public.seru24_login_throttle_fail(p_key text, p_window_seconds int)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or coalesce(p_window_seconds, 0) < 1 then
    return;
  end if;

  insert into seru24.login_failures as f (key_hash, failures, window_start)
  values (p_key, 1, now())
  on conflict (key_hash) do update
    set failures = case when f.window_start + make_interval(secs => p_window_seconds) <= now() then 1
                        else f.failures + 1 end,
        window_start = case when f.window_start + make_interval(secs => p_window_seconds) <= now() then now()
                            else f.window_start end;

  -- bersihkan baris kedaluwarsa sesekali (sekitar 1% panggilan) supaya tabel tetap kecil tanpa cron tambahan
  if random() < 0.01 then
    delete from seru24.login_failures where window_start < now() - interval '1 day';
  end if;
end;
$$;

-- Login berhasil: kosongkan hitungan.
create function public.seru24_login_throttle_clear(p_key text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from seru24.login_failures where key_hash = p_key;
end;
$$;

revoke all on function public.seru24_login_throttle_check(text, int, int) from public, anon, authenticated;
revoke all on function public.seru24_login_throttle_fail(text, int) from public, anon, authenticated;
revoke all on function public.seru24_login_throttle_clear(text) from public, anon, authenticated;
grant execute on function public.seru24_login_throttle_check(text, int, int) to service_role;
grant execute on function public.seru24_login_throttle_fail(text, int) to service_role;
grant execute on function public.seru24_login_throttle_clear(text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Jejak audit perubahan data
-- ---------------------------------------------------------------------------
create table seru24.audit_log (
  id          bigint generated always as identity primary key,
  table_name  varchar(40) not null,
  operation   varchar(6) not null check (operation in ('INSERT', 'UPDATE', 'DELETE')),
  row_key     jsonb not null,
  -- auth.uid() pelaku; null = server (service_role), cron, atau trigger internal. Tanpa foreign key supaya jejak
  -- tetap ada setelah akun dihapus.
  actor_id    uuid,
  old_values  jsonb,
  new_values  jsonb,
  created_at  timestamptz not null default now()
);
create index audit_log_created_idx on seru24.audit_log (created_at);
create index audit_log_table_created_idx on seru24.audit_log (table_name, created_at);
create index audit_log_actor_idx on seru24.audit_log (actor_id, created_at);

alter table seru24.audit_log enable row level security; -- hanya-tambah lewat trigger; klien tidak bisa membaca
revoke all on seru24.audit_log from public, anon, authenticated;

-- Argumen trigger: [0] kolom kunci baris, [1] kolom yang diabaikan. UPDATE hanya menyimpan kolom yang berubah;
-- UPDATE yang hanya mengubah kolom diabaikan tidak dicatat.
create function seru24.audit_row()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_keys text[] := tg_argv[0]::text[];
  v_skip text[] := coalesce(tg_argv[1], '{}')::text[];
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - v_skip end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - v_skip end;
  v_row_key jsonb := '{}'::jsonb;
  v_changed_old jsonb := '{}'::jsonb;
  v_changed_new jsonb := '{}'::jsonb;
  v_col text;
begin
  foreach v_col in array v_keys loop
    v_row_key := v_row_key || jsonb_build_object(v_col, coalesce(v_new, v_old) -> v_col);
  end loop;

  if tg_op = 'UPDATE' then
    for v_col in select jsonb_object_keys(v_new) loop
      if (v_new -> v_col) is distinct from (v_old -> v_col) then
        v_changed_old := v_changed_old || jsonb_build_object(v_col, v_old -> v_col);
        v_changed_new := v_changed_new || jsonb_build_object(v_col, v_new -> v_col);
      end if;
    end loop;
    if v_changed_new = '{}'::jsonb then
      return null;
    end if;
    v_old := v_changed_old;
    v_new := v_changed_new;
  end if;

  insert into seru24.audit_log (table_name, operation, row_key, actor_id, old_values, new_values)
  values (tg_table_name, tg_op, v_row_key, auth.uid(), v_old, v_new);
  return null;
end;
$$;

revoke all on function seru24.audit_row() from public, anon, authenticated;

create trigger profiles_audit
  after insert or update or delete on seru24.profiles
  for each row execute function seru24.audit_row('{id}', '{updated_at}');

create trigger user_keys_audit
  after insert or update or delete on seru24.user_keys
  for each row execute function seru24.audit_row('{user_id,key_version}', '{updated_at}');

create trigger user_devices_audit
  after insert or update or delete on seru24.user_devices
  for each row execute function seru24.audit_row('{id}', '{updated_at,last_seen_at}');

create trigger conversation_members_audit
  after insert or update or delete on seru24.conversation_members
  for each row execute function seru24.audit_row(
    '{conversation_id,user_id}', '{updated_at,last_read_seq,muted,archived,pinned}');

create trigger app_admins_audit
  after insert or update or delete on seru24.app_admins
  for each row execute function seru24.audit_row('{user_id}', '{updated_at}');

-- Retensi 180 hari (pg_cron, sama seperti job harian lain); dilewati bila pg_cron tidak tersedia.
do $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id from cron.job where jobname = 'seru24_prune_audit_log' limit 1;
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;
  perform cron.schedule(
    'seru24_prune_audit_log',
    '40 0 * * *',
    $job$delete from seru24.audit_log where created_at < now() - interval '180 days';$job$
  );
exception when others then
  null;
end;
$$;

commit;
