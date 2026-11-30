-- seru24: saran pengguna untuk memulai chat dan menambah anggota grup.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130160000_seru24_group_scheduled.sql.
--
-- seru24_search_user (cocok persis, 1 hasil) tetap ada dan tidak diubah (dipakai pemindai "Dekat" di HP).
-- Fungsi baru seru24_suggest_users mencari sebagian kata di username ATAU nama tampilan, maksimal 50 hasil, dan bila
-- kata kunci kosong mengembalikan pengguna mana pun (juga maksimal 50).
--
-- Urutan hasil: username persis, lalu awalan username, awalan nama, lalu yang hanya mengandung kata kunci; sisanya
-- berdasarkan username. Pencarian memakai strpos (bukan LIKE) sehingga "_" pada username tidak jadi wildcard.
-- Tidak ikut: akun sendiri, akun di-ban atau dihapus, akun yang memblokir pemanggil, dan akun yang belum punya kunci
-- enkripsi aktif (tidak bisa menerima pesan).
--
-- Catatan privasi: ini membuat daftar pengguna bisa dijelajahi oleh siapa pun yang sudah login (sebelumnya harus tahu
-- username persis). Mitigasi: hanya pengguna terautentikasi, maksimal 50 baris per
-- permintaan, batas 60 permintaan per menit, dan hanya username + nama tampilan (tanpa email, avatar, atau waktu aktif).
-- Rujukan keamanan (OWASP ASVS 4.0.3): V4.1.3 (akses hanya untuk pengguna terautentikasi), V11.1.4 (anti-automation,
-- penyisiran daftar pengguna), V8.3.4 (data pribadi diminimalkan).
-- Untuk pengguna yang sangat banyak, pertimbangkan indeks pg_trgm pada lower(username) dan lower(display_name).

begin;

create function public.seru24_suggest_users(p_query text default '', p_limit int default 50)
returns table (id uuid, username text, display_name text)
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_q text := lower(btrim(coalesce(p_query, '')));
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 50);
begin
  if left(v_q, 1) = '@' then
    v_q := substr(v_q, 2);
  end if;
  v_q := left(v_q, 30);

  if not seru24.rate_limit_ok('suggest_users', 60, interval '1 minute') then
    perform seru24.write_log('warning', 'security', 'rate_limited', 'Saran pengguna dibatasi', null, 429);
    return;
  end if;

  return query
    select p.id, p.username::text, p.display_name::text
    from seru24.profiles p
    where p.id <> v_user
      and p.banned_at is null
      and p.deleted_at is null
      and not exists (select 1 from seru24.user_blocks b
                      where b.blocker_id = p.id and b.blocked_id = v_user and b.deleted_at is null)
      and exists (select 1 from seru24.user_keys k
                  where k.user_id = p.id and k.revoked_at is null and k.deleted_at is null)
      and (v_q = ''
           or strpos(lower(p.username::text), v_q) > 0
           or strpos(lower(coalesce(p.display_name, '')), v_q) > 0)
    order by
      case
        when lower(p.username::text) = v_q then 0
        when v_q <> '' and left(lower(p.username::text), length(v_q)) = v_q then 1
        when v_q <> '' and left(lower(coalesce(p.display_name, '')), length(v_q)) = v_q then 2
        else 3
      end,
      p.username
    limit v_limit;
end;
$$;

revoke all on function public.seru24_suggest_users(text, int) from public, anon;
grant execute on function public.seru24_suggest_users(text, int) to authenticated;

commit;
