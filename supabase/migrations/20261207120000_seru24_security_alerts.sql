-- seru24: kunci global email darurat keamanan (server/utils/security-alert.ts).
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261207110000_seru24_device_management.sql.
-- Sebelum migrasi ini dijalankan, email darurat tetap terkirim, hanya dibatasi per instance serverless.
--
-- Server menghitung kejadian keamanan di memori; saat ambang darurat tercapai, server mengklaim baris per jenis
-- peringatan di sini. Klaim berhasil paling banyak sekali per p_cooldown_seconds, sehingga banyak instance tidak
-- mengirim email yang sama berulang-ulang. Satu baris per jenis: ukuran tabel tetap kecil (hemat tier gratis).
--
-- Rujukan keamanan:
--  - NIST SP 800-61r2 §3.2 (deteksi dan pelaporan insiden), NIST SP 800-92 §4.
--  - OWASP ASVS 4.0.3 V7.2.2 (kejadian keamanan), V4.1.3 (fungsi hanya untuk service_role, tabel tertutup untuk
--    anon/authenticated).

begin;

create table seru24.security_alerts (
  kind          text primary key check (kind ~ '^[a-z_]{1,64}$'),
  last_sent_at  timestamptz not null default now(),
  sent_count    int not null default 1 check (sent_count >= 1)
);

alter table seru24.security_alerts enable row level security; -- tanpa policy: klien tidak bisa membaca/menulis
revoke all on seru24.security_alerts from public, anon, authenticated;

-- true bila jenis ini belum dikirim dalam p_cooldown_seconds terakhir (dan sekarang tercatat terkirim).
create function public.seru24_security_alert_claim(p_kind text, p_cooldown_seconds int)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claimed boolean;
begin
  if p_kind is null or p_kind !~ '^[a-z_]{1,64}$' or coalesce(p_cooldown_seconds, 0) < 60 then
    return false;
  end if;

  insert into seru24.security_alerts as a (kind)
  values (p_kind)
  on conflict (kind) do update
    set last_sent_at = now(), sent_count = a.sent_count + 1
    where a.last_sent_at <= now() - make_interval(secs => p_cooldown_seconds)
  returning true into v_claimed;

  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.seru24_security_alert_claim(text, int) from public, anon, authenticated;
grant execute on function public.seru24_security_alert_claim(text, int) to service_role;

commit;
