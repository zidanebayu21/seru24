-- seru24: halaman "Perangkat saya" (daftar perangkat yang login, cabut satu perangkat, keluar dari semua perangkat lain).
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261207100000_seru24_login_throttle_audit.sql.
-- Sebelum migrasi ini dijalankan, halaman Perangkat menampilkan "belum tersedia"; fitur lain tidak terpengaruh.
--
-- 1. seru24_list_devices: perangkat aktif milik pemanggil, perangkat ini ditandai current.
-- 2. seru24_revoke_device: cabut satu perangkat lain (bukan perangkat ini; untuk itu pakai Keluar).
--    Perangkat yang dicabut langsung ditolak semua RPC (seru24.device_ok) dan keluar otomatis saat dibuka lagi.
-- 3. seru24_revoke_other_devices: cabut semua perangkat selain perangkat ini. Endpoint /api/auth/logout-others
--    sekaligus mencabut refresh token sesi lain di Supabase Auth.
-- 4. seru24_register_device (create or replace, signature sama): perangkat yang dicabut boleh dipakai lagi hanya
--    setelah login ulang dengan password (p_after_login = true). Pemulihan sesi dari refresh token tetap ditolak.
--
-- Perangkat dikenali dari hash header x-visitor-key; nilai mentahnya tidak pernah disimpan.
--
-- Rujukan keamanan (OWASP ASVS 4.0.3):
--  - V3.3.4: pengguna bisa melihat dan mengakhiri sesi/perangkat yang aktif.
--  - V3.3.1 / V3.3.3: pencabutan berlaku di server, bukan hanya menghapus data di klien.
--  - V4.1.3 / V4.2.1: hanya perangkat milik pemanggil yang bisa dilihat dan dicabut (tanpa IDOR, CWE-639).
--  - V7.2.2: pencabutan dicatat di system_logs (dan audit_log lewat trigger user_devices_audit).
--  - V11.1.4: batas 20 pencabutan per menit.

begin;

-- ---------------------------------------------------------------------------
-- 1. Daftar perangkat
-- ---------------------------------------------------------------------------
create function public.seru24_list_devices()
returns table (
  id uuid, platform text, name text, first_seen_at timestamptz, last_seen_at timestamptz,
  trusted boolean, current boolean
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_hash char(64) := seru24.visitor_key_hash();
begin
  if not seru24.device_ok(v_user) then
    raise exception 'perangkat tidak diizinkan' using errcode = '42501';
  end if;

  return query
    select d.id, d.platform::text, d.name::text, d.first_seen_at, d.last_seen_at,
           d.trusted_at is not null, d.visitor_key_hash = v_hash
      from seru24.user_devices d
     where d.user_id = v_user and d.revoked_at is null and d.deleted_at is null
     order by d.visitor_key_hash = v_hash desc, d.last_seen_at desc
     limit 50;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Cabut satu perangkat lain
-- ---------------------------------------------------------------------------
create function public.seru24_revoke_device(p_device uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_hash char(64) := seru24.visitor_key_hash();
  v_device seru24.user_devices%rowtype;
begin
  if not seru24.device_ok(v_user) then
    return jsonb_build_object('ok', false, 'code', 'device_not_registered');
  end if;
  if not seru24.rate_limit_ok('revoke_device', 20, interval '1 minute') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;

  select * into v_device from seru24.user_devices d
   where d.id = p_device and d.user_id = v_user and d.revoked_at is null and d.deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_device.visitor_key_hash = v_hash then
    return jsonb_build_object('ok', false, 'code', 'current_device');
  end if;

  update seru24.user_devices set revoked_at = now(), trusted_at = null where id = v_device.id;
  perform seru24.write_log('notice', 'device', 'device_revoked', 'Perangkat dicabut oleh pemilik akun',
                           jsonb_build_object('device_id', v_device.id, 'platform', v_device.platform), 200, v_user);
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Cabut semua perangkat selain perangkat ini
-- ---------------------------------------------------------------------------
create function public.seru24_revoke_other_devices()
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_hash char(64) := seru24.visitor_key_hash();
  v_count int;
begin
  if not seru24.device_ok(v_user) then
    raise exception 'perangkat tidak diizinkan' using errcode = '42501';
  end if;
  if not seru24.rate_limit_ok('revoke_device', 20, interval '1 minute') then
    raise exception 'terlalu banyak permintaan' using errcode = '54000';
  end if;

  update seru24.user_devices
     set revoked_at = now(), trusted_at = null
   where user_id = v_user and visitor_key_hash <> v_hash and revoked_at is null and deleted_at is null;
  get diagnostics v_count = row_count;

  perform seru24.write_log('notice', 'device', 'devices_revoked_others', 'Semua perangkat lain dicabut',
                           jsonb_build_object('count', v_count), 200, v_user);
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Daftarkan perangkat: perangkat yang dicabut bisa dipakai lagi setelah login dengan password
--    (salinan 20261113050000_seru24_timestamps.sql + cabang re-otorisasi)
-- ---------------------------------------------------------------------------
create or replace function public.seru24_register_device(p_platform text, p_name text, p_after_login boolean default false)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_hash char(64) := seru24.visitor_key_hash();
  v_device seru24.user_devices%rowtype;
  v_is_new boolean;
begin
  if v_hash is null then
    raise exception 'header x-visitor-key wajib' using errcode = '22023';
  end if;

  insert into seru24.user_devices (user_id, visitor_key_hash, platform, name)
  values (v_user, v_hash, p_platform, left(p_name, 60))
  on conflict (user_id, visitor_key_hash)
    do update set last_seen_at = now(), platform = excluded.platform, deleted_at = null
  returning * into v_device;
  v_is_new := v_device.first_seen_at = v_device.last_seen_at;

  if v_device.revoked_at is not null then
    if not coalesce(p_after_login, false) then
      perform seru24.write_log('warning', 'device', 'access_denied', 'Perangkat yang dicabut mencoba masuk', null, 403);
      raise exception 'perangkat tidak diizinkan' using errcode = '42501';
    end if;
    -- baru saja login dengan password: pemilik akun sendiri yang memakai perangkat ini lagi
    update seru24.user_devices set revoked_at = null where id = v_device.id;
    perform seru24.write_log('notice', 'device', 'device_reauthorized', 'Perangkat yang dicabut dipakai lagi setelah login',
                             jsonb_build_object('platform', p_platform));
  end if;

  if v_is_new then
    perform seru24.write_log('notice', 'device', 'new_device', 'Perangkat baru terdaftar',
                             jsonb_build_object('platform', p_platform));
  end if;

  if p_after_login then
    update seru24.user_stats
       set login_count = login_count + 1, failed_login_count = 0,
           last_login_at = now(), last_active_at = now()
     where user_id = v_user;
  end if;

  return jsonb_build_object('is_new', v_is_new, 'trusted', v_device.trusted_at is not null);
end;
$$;

revoke all on function public.seru24_list_devices() from public, anon;
revoke all on function public.seru24_revoke_device(uuid) from public, anon;
revoke all on function public.seru24_revoke_other_devices() from public, anon;
grant execute on function public.seru24_list_devices() to authenticated;
grant execute on function public.seru24_revoke_device(uuid) to authenticated;
grant execute on function public.seru24_revoke_other_devices() to authenticated;

commit;
