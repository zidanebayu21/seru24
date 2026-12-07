-- seru24: pemeriksaan keamanan database yang HANYA MEMBACA katalog (tidak mengubah apa pun).
-- Jalankan manual di SQL Editor Supabase. Setiap bagian seharusnya mengembalikan 0 baris; baris yang muncul adalah
-- temuan yang perlu diperbaiki lewat migrasi baru.
-- Rujukan: OWASP ASVS 4.0.3 V4.1.3 (least privilege), V4.1.5; CWE-269, CWE-426 (search_path), CWE-732.

-- 1. Tabel di schema seru24/public tanpa RLS aktif.
select n.nspname as schema, c.relname as table_name
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where c.relkind = 'r' and n.nspname in ('seru24', 'public') and not c.relrowsecurity
 order by 1, 2;

-- 2. Tabel seru24 yang masih memberi hak langsung ke anon/authenticated/PUBLIC.
select table_schema, table_name, grantee, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'seru24' and grantee in ('anon', 'authenticated', 'PUBLIC')
 order by 2, 3;

-- 3. Fungsi SECURITY DEFINER tanpa search_path terkunci (pembajakan lewat objek di schema lain).
select n.nspname as schema, p.proname as function_name, pg_get_function_identity_arguments(p.oid) as args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where p.prosecdef and n.nspname in ('seru24', 'public')
   and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')
 order by 1, 2;

-- 4. Fungsi seru24_* yang bisa dipanggil anon atau PUBLIC. Satu-satunya yang memang publik:
--    seru24_username_available (cek username saat daftar). Selain itu = temuan.
select p.proname as function_name, pg_get_function_identity_arguments(p.oid) as args,
       has_function_privilege('anon', p.oid, 'execute') as anon_can_execute
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'seru24\_%'
   and has_function_privilege('anon', p.oid, 'execute')
   and p.proname <> 'seru24_username_available'
 order by 1;

-- 5. Fungsi khusus server (dipanggil /api dengan service_role dan menerima p_user dari server) yang bisa dipanggil
--    authenticated: pengguna bisa menyamar sebagai pengguna lain (IDOR, CWE-639). Harus 0 baris.
select p.proname as function_name, pg_get_function_identity_arguments(p.oid) as args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and (p.proname like 'seru24\_file\_%' or p.proname like 'seru24\_login\_%' or p.proname like 'seru24\_signup\_%'
        or p.proname in ('seru24_server_log', 'seru24_login_lookup', 'seru24_push_targets_for_message',
                         'seru24_prune_push_tokens', 'seru24_collect_daily_stats_and_prune'))
   and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
 order by 1;

-- 6. Policy RLS yang memberi akses ke semua baris tanpa syarat (USING true) untuk anon/authenticated.
select schemaname, tablename, policyname, roles, cmd, qual
  from pg_policies
 where schemaname in ('seru24', 'public', 'realtime')
   and (qual is null or qual = 'true')
   and roles && array['anon', 'authenticated', 'public']::name[]
 order by 1, 2;
