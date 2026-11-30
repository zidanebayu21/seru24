-- seru24: pesan terjadwal untuk grup.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130150000_seru24_signup_ip_limit.sql.
--
-- Memakai tabel seru24.scheduled_messages yang sama dengan chat 1-ke-1:
--  1. Kolom baru key_epoch; recipient_key_version jadi boleh kosong (baris grup: key_epoch terisi, recipient kosong;
--     baris 1-ke-1: sebaliknya). Constraint menjaga salah satunya.
--  2. seru24_schedule_group_message / seru24_list_group_scheduled (baru). seru24_cancel_scheduled yang ada berlaku untuk
--     kedua jenis (berdasarkan id pengirim).
--  3. seru24.dispatch_scheduled_messages ditulis ulang (create or replace, signature sama) dengan cabang grup.
--     Perilaku untuk chat 1-ke-1 tidak berubah.
--
-- Pesan grup dienkripsi dengan group key epoch SAAT dijadwalkan. Bila epoch berganti sebelum waktu kirim (ada anggota
-- keluar/dikeluarkan atau kunci dirotasi), server tidak bisa mengenkripsi ulang (tidak punya kunci): jadwal ditandai gagal
-- ('stale_epoch') dan pengirim diminta menjadwalkan ulang. Server tetap hanya menyimpan ciphertext.
--
-- Rujukan keamanan (OWASP ASVS 4.0.3):
--  - V4.1.3 / V4.2.1: hanya anggota aktif yang bisa menjadwalkan; jadwal hanya terlihat dan bisa dibatalkan pengirimnya.
--  - V11.1.4: batas 20 jadwal tertunda per pengguna dan 20 permintaan per menit.
--  - V5.1.3: kind, epoch, dan balasan divalidasi di server saat menjadwalkan dan saat melepas.
-- Dry run lokal disarankan sebelum dijalankan (lihat README, "Dry run migrasi").

begin;

alter table seru24.scheduled_messages add column if not exists key_epoch int;
alter table seru24.scheduled_messages alter column recipient_key_version drop not null;
alter table seru24.scheduled_messages drop constraint if exists scheduled_messages_kind_chk;
alter table seru24.scheduled_messages add constraint scheduled_messages_kind_chk check (
  (key_epoch is null and recipient_key_version is not null) or (key_epoch is not null and recipient_key_version is null));

-- ---------------------------------------------------------------------------
-- 1. Jadwalkan pesan grup
-- ---------------------------------------------------------------------------
create function public.seru24_schedule_group_message(
  p_conversation_id uuid, p_client_msg_id uuid,
  p_ciphertext text, p_nonce text,
  p_sender_key_version smallint, p_key_epoch int,
  p_send_at timestamptz,
  p_reply_to uuid default null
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
    (conversation_id, sender_id, client_msg_id, ciphertext, nonce,
     sender_key_version, recipient_key_version, key_epoch, reply_to, send_at)
  values
    (p_conversation_id, v_user, p_client_msg_id, p_ciphertext, p_nonce,
     p_sender_key_version, null, p_key_epoch, p_reply_to, p_send_at)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id, 'send_at', v_row.send_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Daftar jadwal milik pengirim di satu grup (menunggu, plus gagal 7 hari terakhir)
-- ---------------------------------------------------------------------------
create function public.seru24_list_group_scheduled(p_conversation_id uuid)
returns table (
  id uuid, client_msg_id uuid, ciphertext text, nonce text,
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
    select s.id, s.client_msg_id, s.ciphertext, s.nonce, s.sender_key_version, s.key_epoch,
           s.send_at, s.status, s.error_code
      from seru24.scheduled_messages s
     where s.sender_id = v_user and s.conversation_id = p_conversation_id and s.key_epoch is not null
       and (s.status = 'pending' or (s.status = 'failed' and s.processed_at > now() - interval '7 days'))
     order by s.send_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Pengirim jadwal (dipanggil pg_cron tiap menit): chat 1-ke-1 seperti sebelumnya + cabang grup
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
            when v_row.reply_to is not null and not exists (select 1 from seru24.messages r
                               where r.id = v_row.reply_to and r.conversation_id = v_row.conversation_id) then 'invalid_reply'
            else null
          end;

          if v_code is null then
            update seru24.conversations
               set last_seq = last_seq + 1, last_message_at = now()
             where id = v_row.conversation_id
            returning * into v_conversation;

            insert into seru24.messages
              (conversation_id, sender_id, seq, client_msg_id, kind, ciphertext, nonce,
               sender_key_version, recipient_key_version, key_epoch, reply_to, expires_at)
            values
              (v_row.conversation_id, v_row.sender_id, v_conversation.last_seq, v_row.client_msg_id, 'text',
               v_row.ciphertext, v_row.nonce, v_row.sender_key_version, null, v_row.key_epoch, v_row.reply_to,
               case when v_conversation.disappear_after_seconds is not null
                    then now() + make_interval(secs => v_conversation.disappear_after_seconds) end);
          end if;
        else
          v_peer := seru24.peer_of(v_row.conversation_id, v_row.sender_id);
          v_code := case
            when v_conversation.id is null or not seru24.is_member(v_row.conversation_id, v_row.sender_id) then 'not_member'
            when exists (select 1 from seru24.profiles p where p.id = v_row.sender_id and p.banned_at is not null) then 'unavailable'
            when seru24.is_blocked_between(v_row.sender_id, v_peer) or not seru24.is_active_profile(v_peer) then 'unavailable'
            when not seru24.key_valid(v_row.sender_id, v_row.sender_key_version)
              or not seru24.key_valid(v_peer, v_row.recipient_key_version) then 'stale_key'
            when v_row.reply_to is not null and not exists (select 1 from seru24.messages r
                               where r.id = v_row.reply_to and r.conversation_id = v_row.conversation_id) then 'invalid_reply'
            else null
          end;

          if v_code is null then
            if v_conversation.status = 'pending' and v_conversation.requested_by is distinct from v_row.sender_id then
              update seru24.conversations set status = 'accepted' where id = v_row.conversation_id;
            end if;

            update seru24.conversations
               set last_seq = last_seq + 1, last_message_at = now()
             where id = v_row.conversation_id
            returning * into v_conversation;

            insert into seru24.messages
              (conversation_id, sender_id, seq, client_msg_id, kind, ciphertext, nonce,
               sender_key_version, recipient_key_version, reply_to, expires_at)
            values
              (v_row.conversation_id, v_row.sender_id, v_conversation.last_seq, v_row.client_msg_id, 'text',
               v_row.ciphertext, v_row.nonce, v_row.sender_key_version, v_row.recipient_key_version, v_row.reply_to,
               case when v_conversation.disappear_after_seconds is not null
                    then now() + make_interval(secs => v_conversation.disappear_after_seconds) end);
          end if;
        end if;

        if v_code is null then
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

revoke all on function seru24.dispatch_scheduled_messages() from public, anon, authenticated;

revoke all on function public.seru24_schedule_group_message(uuid, uuid, text, text, smallint, int, timestamptz, uuid) from public, anon;
revoke all on function public.seru24_list_group_scheduled(uuid) from public, anon;
grant execute on function public.seru24_schedule_group_message(uuid, uuid, text, text, smallint, int, timestamptz, uuid) to authenticated;
grant execute on function public.seru24_list_group_scheduled(uuid) to authenticated;

commit;
