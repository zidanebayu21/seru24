-- Meringankan beban pengirim pesan terjadwal.
-- Latar belakang: pada 2026-12-09 sekitar 03:14 UTC database tidak merespons. Dalam 24 jam, job pg_cron
-- 'seru24_dispatch_scheduled' (tiap menit) gagal 187 kali dengan "job startup timeout". Tiap eksekusi pg_cron membuka satu
-- koneksi baru, jadi pada instance kecil jadwal tiap menit ikut menumpuk beban saat database lambat.
-- Perubahan: jadwal dari tiap menit menjadi tiap 2 menit. Akibatnya pesan terjadwal bisa terkirim terlambat paling lama
-- sekitar 2 menit (sebelumnya sekitar 1 menit). Isi fungsi seru24.dispatch_scheduled_messages() tidak diubah.
-- Bila ingin kembali ke tiap menit, ganti '*/2 * * * *' menjadi '* * * * *' lalu jalankan ulang dua pernyataan di bawah.
-- Prasyarat: ekstensi pg_cron aktif. Error sengaja tidak ditelan (sama seperti 20261119140000).

create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'seru24_dispatch_scheduled';

select cron.schedule('seru24_dispatch_scheduled', '*/2 * * * *', 'select seru24.dispatch_scheduled_messages();');

-- Riwayat eksekusi pg_cron (cron.job_run_details) ditulis tiap eksekusi dan tidak pernah dibersihkan otomatis. Pada DB free
-- yang kecil, tabel itu ikut membebani tulis dan ukuran. Simpan 2 hari saja, dibersihkan harian (pola sama dengan job retensi lain).
select cron.unschedule(jobid) from cron.job where jobname = 'seru24_prune_cron_history';

select cron.schedule(
  'seru24_prune_cron_history',
  '50 0 * * *',
  'delete from cron.job_run_details where end_time < now() - interval ''2 days'''
);
-- Catatan: sengaja memakai kutip biasa (bukan $job$...$job$) karena sebagian klien SQL (mis. HeidiSQL) memotong pernyataan
-- di setiap titik koma dan salah mengenali dollar-quote ("unterminated dollar-quoted string").

-- pemeriksaan: harus ada 2 baris aktif; seru24_dispatch_scheduled berjadwal '*/2 * * * *'
select jobid, jobname, schedule, active from cron.job
 where jobname in ('seru24_dispatch_scheduled', 'seru24_prune_cron_history') order by jobname;
