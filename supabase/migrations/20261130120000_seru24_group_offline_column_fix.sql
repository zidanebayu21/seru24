-- seru24: perbaikan untuk 20261130100000_seru24_groups.sql.
-- Migrasi grup menulis ulang seru24_get_messages, seru24_get_group_messages, seru24_send_group_message dan trigger
-- broadcast_message dengan merujuk messages.offline_sent_at. Kolom itu berasal dari
-- 20261120100000_seru24_offline_sent_at.sql yang ternyata belum dijalankan di database ini, sehingga membaca
-- dan mengirim pesan gagal dengan "column m.offline_sent_at does not exist" (SQLSTATE 42703).
-- Di sini hanya kolomnya yang ditambahkan (nullable, idempoten); fungsi lama seru24_send_message tetap berlaku.
-- Dijalankan MANUAL oleh pemilik proyek.
--
-- Catatan: jangan jalankan 20261120100000_seru24_offline_sent_at.sql SESUDAH ini tanpa mengulang bagian 4
-- 20261130100000_seru24_groups.sql, karena file itu menimpa broadcast_message dan seru24_get_messages
-- dengan versi tanpa key_epoch dan tanpa penjaga kind = 'direct'.

begin;

alter table seru24.messages add column if not exists offline_sent_at timestamptz;

commit;
