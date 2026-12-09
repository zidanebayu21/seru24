-- DRY RUN untuk migrasi 20261209100000_seru24_dispatch_cron_ringan.sql: HANYA MEMBACA, tidak mengubah apa pun.
-- Jalankan per pernyataan (di klien yang memotong di titik koma) dan bandingkan hasilnya dengan komentar "yang diharapkan".

-- 1. pg_cron aktif? (yang diharapkan: 1 baris)
select extname, extversion from pg_extension where extname = 'pg_cron';

-- 2. Kondisi job sekarang (yang diharapkan sebelum migrasi: seru24_dispatch_scheduled berjadwal '* * * * *',
--    seru24_prune_cron_history belum ada; sesudah migrasi: '*/2 * * * *' dan prune berjadwal '50 0 * * *')
select jobid, jobname, schedule, active, command from cron.job
 where jobname in ('seru24_dispatch_scheduled', 'seru24_prune_cron_history') order by jobname;

-- 3. Berapa baris riwayat yang akan dihapus job prune, dan seberapa besar tabelnya
select count(*) filter (where end_time < now() - interval '2 days') as akan_dihapus,
       count(*) as total,
       pg_size_pretty(pg_total_relation_size('cron.job_run_details')) as ukuran
  from cron.job_run_details;

-- 4. Kegagalan job pengirim 24 jam terakhir (gambaran sebelum perubahan)
select status, count(*) as jumlah, max(end_time - start_time) as durasi_terlama
  from cron.job_run_details
 where start_time > now() - interval '24 hours'
 group by status order by jumlah desc;

-- 5. Pesan terjadwal yang menunggu (yang diharapkan: kecil; ini beban nyata fungsi pengirim)
select count(*) as menunggu, min(send_at) as tertua
  from seru24.scheduled_messages where status = 'pending';

-- 6. Teks perintah job prune seperti yang akan didaftarkan (hanya ditampilkan, tidak dijalankan)
select 'delete from cron.job_run_details where end_time < now() - interval ''2 days''' as perintah_prune;
