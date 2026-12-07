-- seru24: pesan terjadwal berisi dokumen dan pesan suara (chat 1-ke-1 dan grup).
-- Dijalankan MANUAL oleh pemilik proyek, SETELAH 20261130160000_seru24_group_scheduled.sql (butuh kolom key_epoch)
-- dan 20261207120000_seru24_security_alerts.sql.
-- Sebelum migrasi ini dijalankan, menjadwalkan dokumen/suara menjawab "Jadwal dokumen belum tersedia"; jadwal teks
-- tetap berjalan seperti biasa.
--
-- Alur: file dienkripsi dan diunggah di perangkat pengirim SAAT dijadwalkan (status lampiran 'ready'), lalu pesan
-- kind 'file' berisi kunci file (E2EE) disimpan di scheduled_messages. Pada waktunya dispatcher memasukkan pesan
-- dengan kind dan attachment_id yang sama; isi file dan kuncinya tetap tidak terbaca server.
--
-- 1. scheduled_messages: kolom kind ('text' | 'file') dan attachment_id.
-- 2. seru24.scheduled_attachment_ok: pemeriksaan lampiran bersama (saat menjadwalkan dan saat melepas).
-- 3. seru24_schedule_message / seru24_schedule_group_message: parameter p_kind + p_attachment_id (di akhir, default
--    teks). Signature BERUBAH: fungsi lama di-drop lalu dibuat ulang, hak akses diberikan lagi.
-- 4. seru24_list_scheduled / seru24_list_group_scheduled: kolom kind ditambahkan (tipe hasil berubah: drop + create).
-- 5. seru24.dispatch_scheduled_messages: memakai kind dan attachment_id baris jadwal (create or replace).
-- 6. seru24_file_cleanup_candidates: lampiran yang dipegang jadwal tertunda tidak dibersihkan (jadwal bisa 30 hari,
--    pembersihan menghapus lampiran tanpa pesan setelah 1 hari). Jadwal yang dibatalkan/gagal melepas lampirannya,
--    sehingga file itu dibersihkan otomatis.
--
-- Rujukan keamanan (OWASP ASVS 4.0.3):
--  - V4.1.3 / V4.2.1: lampiran harus milik pengirim, di percakapan yang sama, belum dipakai pesan atau jadwal lain
--    (tanpa IDOR, CWE-639).
--  - V5.1.3: kind dan lampiran divalidasi di server saat menjadwalkan DAN saat melepas, bukan dipercaya dari klien.
--  - V11.1.4: batas 20 jadwal tertunda per pengguna dan 20 permintaan per menit tetap berlaku.

begin;

-- ---------------------------------------------------------------------------
-- 1. Kolom baru
-- ---------------------------------------------------------------------------
alter table seru24.scheduled_messages add column if not exists kind text not null default 'text';
alter table seru24.scheduled_messages add column if not exists attachment_id uuid
  references seru24.attachments (id) on delete cascade;
alter table seru24.scheduled_messages drop constraint if exists scheduled_messages_content_chk;
alter table seru24.scheduled_messages add constraint scheduled_messages_content_chk check (
  (kind = 'text' and attachment_id is null) or (kind = 'file' and attachment_id is not null));
create index if not exists scheduled_messages_attachment_idx on seru24.scheduled_messages (attachment_id)
  where attachment_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Pemeriksaan lampiran bersama
-- ---------------------------------------------------------------------------
-- true bila isi jadwal sah: teks tanpa lampiran, atau file dengan lampiran 'ready' milik pengirim di percakapan ini
-- yang belum dipakai pesan maupun jadwal tertunda lain (p_schedule_id = jadwal yang sedang diperiksa, bila ada).
create function seru24.scheduled_attachment_ok(
  p_kind text, p_attachment_id uuid, p_conversation_id uuid, p_user uuid, p_schedule_id uuid default null
) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_kind = 'text' then p_attachment_id is null
    when p_kind = 'file' then exists (
      select 1 from seru24.attachments a
       where a.id = p_attachment_id and a.conversation_id = p_conversation_id
         and a.uploader_id = p_user and a.status = 'ready'
         and not exists (select 1 from seru24.messages m where m.attachment_id = a.id)
         and not exists (select 1 from seru24.scheduled_messages s
                          where s.attachment_id = a.id and s.status = 'pending'
                            and s.id is distinct from p_schedule_id))
    else false
  end
$$;

revoke all on function seru24.scheduled_attachment_ok(text, uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3a. Jadwalkan pesan 1-ke-1 (salinan 20261119130000 + kind/lampiran)
-- ---------------------------------------------------------------------------
drop function if exists public.seru24_schedule_message(uuid, uuid, text, text, smallint, smallint, timestamptz, uuid);

create function public.seru24_schedule_message(
  p_conversation_id uuid, p_client_msg_id uuid,
  p_ciphertext text, p_nonce text,
  p_sender_key_version smallint, p_recipient_key_version smallint,
  p_send_at timestamptz,
  p_reply_to uuid default null,
  p_kind text default 'text', p_attachment_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_peer uuid;
  v_code text;
  v_row seru24.scheduled_messages%rowtype;
begin
  select * into v_row from seru24.scheduled_messages s
   where s.sender_id = v_user and s.client_msg_id = p_client_msg_id;
  if found then
    return jsonb_build_object('ok', true, 'code', 'duplicate', 'id', v_row.id, 'send_at', v_row.send_at);
  end if;

  v_peer := seru24.peer_of(p_conversation_id, v_user);

  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when not seru24.is_member(p_conversation_id, v_user) then 'not_member'
    when seru24.is_blocked_between(v_user, v_peer) or not seru24.is_active_profile(v_peer) then 'unavailable'
    when p_kind is null or p_kind not in ('text', 'file') then 'unsupported_kind'
    when not seru24.scheduled_attachment_ok(p_kind, p_attachment_id, p_conversation_id, v_user) then 'invalid_attachment'
    when p_send_at < now() + interval '30 seconds' then 'too_soon'
    when p_send_at > now() + interval '30 days' then 'too_far'
    when not seru24.key_valid(v_user, p_sender_key_version)
      or not seru24.key_valid(v_peer, p_recipient_key_version) then 'stale_key'
    when p_reply_to is not null and not exists (select 1 from seru24.messages r
                       where r.id = p_reply_to and r.conversation_id = p_conversation_id) then 'invalid_reply'
    when (select count(*) from seru24.scheduled_messages s
           where s.sender_id = v_user and s.status = 'pending') >= 20 then 'too_many'
    when not seru24.rate_limit_ok('schedule_message', 20, interval '1 minute') then 'rate_limited'
    else null
  end;

  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  insert into seru24.scheduled_messages
    (conversation_id, sender_id, client_msg_id, kind, attachment_id, ciphertext, nonce,
     sender_key_version, recipient_key_version, reply_to, send_at)
  values
    (p_conversation_id, v_user, p_client_msg_id, p_kind, p_attachment_id, p_ciphertext, p_nonce,
     p_sender_key_version, p_recipient_key_version, p_reply_to, p_send_at)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id, 'send_at', v_row.send_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3b. Jadwalkan pesan grup (salinan 20261130160000 + kind/lampiran)
-- ---------------------------------------------------------------------------
drop function if exists public.seru24_schedule_group_message(uuid, uuid, text, text, smallint, int, timestamptz, uuid);

create function public.seru24_schedule_group_message(
  p_conversation_id uuid, p_client_msg_id uuid,
  p_ciphertext text, p_nonce text,
  p_sender_key_version smallint, p_key_epoch int,
  p_send_at timestamptz,
  p_reply_to uuid default null,
  p_kind text default 'text', p_attachment_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_conversation seru24.conversations%rowtype;
  v_code text;
  v_row seru24.scheduled_messages%rowtype;
begin
  select * into v_row from seru24.scheduled_messages s
   where s.sender_id = v_user and s.client_msg_id = p_client_msg_id;
  if found then
    return jsonb_build_object('ok', true, 'code', 'duplicate', 'id', v_row.id, 'send_at', v_row.send_at);
  end if;

  select * into v_conversation from seru24.conversations c
   where c.id = p_conversation_id and c.kind = 'group' and c.deleted_at is null;

  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when v_conversation.id is null or seru24.group_role(p_conversation_id, v_user) is null then 'not_member'
    when p_ciphertext is null or p_ciphertext = '' or p_nonce is null or p_nonce !~ '^[A-Za-z0-9+/]{16}$' then 'invalid_input'
    when p_kind is null or p_kind not in ('text', 'file') then 'unsupported_kind'
    when not seru24.scheduled_attachment_ok(p_kind, p_attachment_id, p_conversation_id, v_user) then 'invalid_attachment'
    when p_send_at < now() + interval '30 seconds' then 'too_soon'
    when p_send_at > now() + interval '30 days' then 'too_far'
    when p_key_epoch is distinct from v_conversation.key_epoch then 'stale_epoch'
    when not seru24.key_valid(v_user, p_sender_key_version) then 'stale_key'
    when p_reply_to is not null and not exists (select 1 from seru24.messages r
                       where r.id = p_reply_to and r.conversation_id = p_conversation_id) then 'invalid_reply'
    when (select count(*) from seru24.scheduled_messages s
           where s.sender_id = v_user and s.status = 'pending') >= 20 then 'too_many'
    when not seru24.rate_limit_ok('schedule_message', 20, interval '1 minute') then 'rate_limited'
    else null
  end;

  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  insert into seru24.scheduled_messages
    (conversation_id, sender_id, client_msg_id, kind, attachment_id, ciphertext, nonce,
     sender_key_version, recipient_key_version, key_epoch, reply_to, send_at)
  values
    (p_conversation_id, v_user, p_client_msg_id, p_kind, p_attachment_id, p_ciphertext, p_nonce,
     p_sender_key_version, null, p_key_epoch, p_reply_to, p_send_at)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id, 'send_at', v_row.send_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Daftar jadwal (+ kolom kind; key_epoch is null = 1-ke-1, terisi = grup)
-- ---------------------------------------------------------------------------
drop function if exists public.seru24_list_scheduled(uuid);
drop function if exists public.seru24_list_group_scheduled(uuid);

create function public.seru24_list_scheduled(p_conversation_id uuid)
returns table (
  id uuid, client_msg_id uuid, kind text, ciphertext text, nonce text,
  sender_key_version smallint, recipient_key_version smallint,
  send_at timestamptz, status text, error_code text
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  return query
    select s.id, s.client_msg_id, s.kind, s.ciphertext, s.nonce, s.sender_key_version, s.recipient_key_version,
           s.send_at, s.status, s.error_code
      from seru24.scheduled_messages s
     where s.sender_id = v_user and s.conversation_id = p_conversation_id and s.key_epoch is null
       and (s.status = 'pending' or (s.status = 'failed' and s.processed_at > now() - interval '7 days'))
     order by s.send_at;
end;
$$;

create function public.seru24_list_group_scheduled(p_conversation_id uuid)
returns table (
  id uuid, client_msg_id uuid, kind text, ciphertext text, nonce text,
  sender_key_version smallint, key_epoch int,
  send_at timestamptz, status text, error_code text
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  return query
    select s.id, s.client_msg_id, s.kind, s.ciphertext, s.nonce, s.sender_key_version, s.key_epoch,
           s.send_at, s.status, s.error_code
      from seru24.scheduled_messages s
     where s.sender_id = v_user and s.conversation_id = p_conversation_id and s.key_epoch is not null
       and (s.status = 'pending' or (s.status = 'failed' and s.processed_at > now() - interval '7 days'))
     order by s.send_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Pengirim jadwal (pg_cron tiap menit). Satu insert untuk kedua jenis: baris grup punya key_epoch dan
--    recipient_key_version kosong, baris 1-ke-1 sebaliknya (dijaga scheduled_messages_kind_chk).
-- ---------------------------------------------------------------------------
create or replace function seru24.dispatch_scheduled_messages() returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row seru24.scheduled_messages%rowtype;
  v_conversation seru24.conversations%rowtype;
  v_peer uuid;
  v_code text;
  v_sent int := 0;
begin
  for v_row in
    select * from seru24.scheduled_messages s
     where s.status = 'pending' and s.send_at <= now()
     order by s.send_at
     limit 200
     for update skip locked
  loop
    v_code := null;
    begin
      if exists (select 1 from seru24.messages m where m.sender_id = v_row.sender_id and m.client_msg_id = v_row.client_msg_id) then
        v_code := null; -- sudah terkirim sebelumnya; tandai selesai saja
      else
        select * into v_conversation from seru24.conversations c where c.id = v_row.conversation_id;

        if v_row.key_epoch is not null then
          -- grup: anggota aktif, tidak diblokir server, epoch masih sama, kunci pengirim masih berlaku
          v_code := case
            when v_conversation.id is null or v_conversation.kind <> 'group' or v_conversation.deleted_at is not null
              or seru24.group_role(v_row.conversation_id, v_row.sender_id) is null then 'not_member'
            when exists (select 1 from seru24.profiles p where p.id = v_row.sender_id and p.banned_at is not null) then 'unavailable'
            when v_row.key_epoch is distinct from v_conversation.key_epoch then 'stale_epoch'
            when not seru24.key_valid(v_row.sender_id, v_row.sender_key_version) then 'stale_key'
            else null
          end;
        else
          v_peer := seru24.peer_of(v_row.conversation_id, v_row.sender_id);
          v_code := case
            when v_conversation.id is null or not seru24.is_member(v_row.conversation_id, v_row.sender_id) then 'not_member'
            when exists (select 1 from seru24.profiles p where p.id = v_row.sender_id and p.banned_at is not null) then 'unavailable'
            when seru24.is_blocked_between(v_row.sender_id, v_peer) or not seru24.is_active_profile(v_peer) then 'unavailable'
            when not seru24.key_valid(v_row.sender_id, v_row.sender_key_version)
              or not seru24.key_valid(v_peer, v_row.recipient_key_version) then 'stale_key'
            else null
          end;
        end if;

        -- pemeriksaan bersama kedua jenis
        v_code := coalesce(v_code, case
          when not seru24.scheduled_attachment_ok(v_row.kind, v_row.attachment_id, v_row.conversation_id,
                                                  v_row.sender_id, v_row.id) then 'invalid_attachment'
          when v_row.reply_to is not null and not exists (select 1 from seru24.messages r
                             where r.id = v_row.reply_to and r.conversation_id = v_row.conversation_id) then 'invalid_reply'
          else null
        end);

        if v_code is null then
          if v_row.key_epoch is null and v_conversation.status = 'pending'
             and v_conversation.requested_by is distinct from v_row.sender_id then
            update seru24.conversations set status = 'accepted' where id = v_row.conversation_id;
          end if;

          update seru24.conversations
             set last_seq = last_seq + 1, last_message_at = now()
           where id = v_row.conversation_id
          returning * into v_conversation;

          insert into seru24.messages
            (conversation_id, sender_id, seq, client_msg_id, kind, ciphertext, nonce,
             sender_key_version, recipient_key_version, key_epoch, reply_to, attachment_id, expires_at)
          values
            (v_row.conversation_id, v_row.sender_id, v_conversation.last_seq, v_row.client_msg_id, v_row.kind,
             v_row.ciphertext, v_row.nonce, v_row.sender_key_version, v_row.recipient_key_version, v_row.key_epoch,
             v_row.reply_to, v_row.attachment_id,
             case when v_conversation.disappear_after_seconds is not null
                  then now() + make_interval(secs => v_conversation.disappear_after_seconds) end);

          update seru24.conversation_members set last_read_seq = v_conversation.last_seq
           where conversation_id = v_row.conversation_id and user_id = v_row.sender_id;
          update seru24.user_stats
             set messages_sent = messages_sent + 1, last_active_at = now()
           where user_id = v_row.sender_id;
          v_sent := v_sent + 1;
        end if;
      end if;

      update seru24.scheduled_messages
         set status = case when v_code is null then 'sent' else 'failed' end,
             error_code = v_code, processed_at = now(),
             ciphertext = case when v_code is null then '' else ciphertext end,
             nonce = case when v_code is null then '' else nonce end
       where id = v_row.id;
    exception when others then
      -- satu baris bermasalah tidak boleh menghentikan yang lain
      update seru24.scheduled_messages
         set status = 'failed', error_code = 'internal', processed_at = now()
       where id = v_row.id;
    end;
  end loop;

  -- bersihkan catatan lama
  delete from seru24.scheduled_messages
   where status in ('sent', 'cancelled') and processed_at < now() - interval '1 day';
  delete from seru24.scheduled_messages
   where status = 'failed' and processed_at < now() - interval '7 days';

  return v_sent;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Pembersihan lampiran: jangan sentuh lampiran yang dipegang jadwal tertunda
--    (salinan 20261118110000 + syarat scheduled_messages)
-- ---------------------------------------------------------------------------
create or replace function public.seru24_file_cleanup_candidates(p_limit int default 200)
returns table (id uuid, drive_file_id text)
language sql stable security definer
set search_path = ''
as $$
  select a.id, a.drive_file_id
  from seru24.attachments a
  where a.created_at < now() - interval '1 day'
    and (a.status = 'uploading'
         or (a.status = 'ready'
             and not exists (select 1 from seru24.messages m
                              where m.attachment_id = a.id and m.deleted_at is null
                                and (m.expires_at is null or m.expires_at > now()))
             and not exists (select 1 from seru24.scheduled_messages s
                              where s.attachment_id = a.id and s.status = 'pending')))
  order by a.created_at
  limit least(greatest(coalesce(p_limit, 200), 1), 1000)
$$;

revoke all on function seru24.dispatch_scheduled_messages() from public, anon, authenticated;
revoke all on function public.seru24_file_cleanup_candidates(int) from public, anon, authenticated;
grant execute on function public.seru24_file_cleanup_candidates(int) to service_role;

revoke all on function public.seru24_schedule_message(uuid, uuid, text, text, smallint, smallint, timestamptz, uuid, text, uuid) from public, anon;
revoke all on function public.seru24_schedule_group_message(uuid, uuid, text, text, smallint, int, timestamptz, uuid, text, uuid) from public, anon;
revoke all on function public.seru24_list_scheduled(uuid) from public, anon;
revoke all on function public.seru24_list_group_scheduled(uuid) from public, anon;
grant execute on function public.seru24_schedule_message(uuid, uuid, text, text, smallint, smallint, timestamptz, uuid, text, uuid) to authenticated;
grant execute on function public.seru24_schedule_group_message(uuid, uuid, text, text, smallint, int, timestamptz, uuid, text, uuid) to authenticated;
grant execute on function public.seru24_list_scheduled(uuid) to authenticated;
grant execute on function public.seru24_list_group_scheduled(uuid) to authenticated;

commit;
