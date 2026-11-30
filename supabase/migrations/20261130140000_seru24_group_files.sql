-- seru24: lampiran (file, gambar, pesan suara) untuk grup.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130130000_seru24_group_receipts_push.sql.
--
-- Yang berubah:
--  1. seru24_file_begin (create or replace, signature sama): percakapan grup memakai keanggotaan grup, bukan lawan bicara.
--  2. seru24_send_group_message: menerima p_kind ('text' | 'file') dan p_attachment_id. Signature BERUBAH (dua parameter
--     bawaan di belakang), jadi fungsi lama di-drop lalu dibuat ulang dan hak aksesnya diberikan lagi.
-- Pengunduhan (seru24_file_for_download) sudah berlaku untuk grup: memakai seru24.is_member (anggota aktif saja).
-- Isi file tetap dienkripsi di perangkat pengirim; kunci file ada di dalam pesan grup yang terenkripsi (kind 'file'),
-- jadi server dan Drive hanya melihat blob acak. Dry run lokal disarankan sebelum dijalankan (lihat README).
--
-- Rujukan keamanan (OWASP ASVS 4.0.3):
--  - V4.1.3 / V4.2.1: hanya anggota grup aktif yang boleh membuat lampiran; hanya pengunggah yang boleh melampirkannya,
--    dan satu lampiran hanya untuk satu pesan.
--  - V12.1.1 / V12.1.2: batas ukuran 50 MiB + tag GCM dan batas 100 lampiran per jam per pengguna tetap berlaku.
--  - V5.1.3: kind dan lampiran divalidasi di server, bukan dipercaya dari klien.

begin;

-- ---------------------------------------------------------------------------
-- 1. seru24_file_begin: grup
-- ---------------------------------------------------------------------------
create or replace function public.seru24_file_begin(p_user uuid, p_conversation_id uuid, p_size int)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_group boolean := exists (select 1 from seru24.conversations c
                              where c.id = p_conversation_id and c.kind = 'group' and c.deleted_at is null);
  v_peer uuid := case when v_group then null else seru24.peer_of(p_conversation_id, p_user) end;
  v_id uuid := gen_random_uuid();
  v_code text;
begin
  v_code := case
    when p_size is null or p_size < 1 or p_size > 52428816 then 'too_large'
    when not seru24.is_member(p_conversation_id, p_user) then 'not_member'
    when v_group and seru24.group_role(p_conversation_id, p_user) is null then 'not_member'
    when not v_group and (v_peer is null or seru24.is_blocked_between(p_user, v_peer) or not seru24.is_active_profile(v_peer)) then 'unavailable'
    when (select count(*) from seru24.attachments a
           where a.uploader_id = p_user and a.created_at > now() - interval '1 hour') >= 100 then 'rate_limited'
    else null
  end;
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  insert into seru24.attachments (id, conversation_id, uploader_id, storage_path, size_bytes)
  values (v_id, p_conversation_id, p_user, 'seru24/' || p_conversation_id || '/' || v_id, p_size);
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. seru24_send_group_message: kind 'file' + lampiran
-- ---------------------------------------------------------------------------
drop function public.seru24_send_group_message(uuid, uuid, text, text, smallint, int, uuid, timestamptz);

create function public.seru24_send_group_message(
  p_conversation_id uuid, p_client_msg_id uuid, p_ciphertext text, p_nonce text,
  p_sender_key_version smallint, p_key_epoch int,
  p_reply_to uuid default null, p_offline_sent_at timestamptz default null,
  p_kind text default 'text', p_attachment_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_existing seru24.messages%rowtype;
  v_conversation seru24.conversations%rowtype;
  v_code text;
  v_message seru24.messages%rowtype;
  v_offline timestamptz := case when p_offline_sent_at is null then null
                                else least(greatest(p_offline_sent_at, now() - interval '7 days'), now()) end;
begin
  select * into v_existing from seru24.messages m
   where m.sender_id = v_user and m.client_msg_id = p_client_msg_id;
  if found then
    return jsonb_build_object('ok', true, 'code', 'duplicate', 'id', v_existing.id,
                              'seq', v_existing.seq, 'created_at', v_existing.created_at,
                              'offline_sent_at', v_existing.offline_sent_at);
  end if;

  select * into v_conversation from seru24.conversations c where c.id = p_conversation_id and c.kind = 'group';

  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when v_conversation.id is null or seru24.group_role(p_conversation_id, v_user) is null then 'not_member'
    when p_kind not in ('text', 'file') then 'unsupported_kind'
    when (p_kind = 'text') <> (p_attachment_id is null) then 'invalid_attachment'
    when p_kind = 'file' and not exists (
           select 1 from seru24.attachments a
            where a.id = p_attachment_id and a.conversation_id = p_conversation_id
              and a.uploader_id = v_user and a.status = 'ready'
              and not exists (select 1 from seru24.messages u where u.attachment_id = a.id)) then 'invalid_attachment'
    when p_key_epoch is distinct from v_conversation.key_epoch then 'stale_epoch'
    when not seru24.key_valid(v_user, p_sender_key_version) then 'stale_key'
    when p_ciphertext is null or p_nonce !~ '^[A-Za-z0-9+/]{16}$' then 'invalid_input'
    when p_reply_to is not null and not exists (select 1 from seru24.messages r
                       where r.id = p_reply_to and r.conversation_id = p_conversation_id) then 'invalid_reply'
    when not seru24.rate_limit_ok('send_message', 60, interval '1 minute') then 'rate_limited'
    else null
  end;

  if v_code is not null then
    update seru24.user_stats set messages_rejected = messages_rejected + 1 where user_id = v_user;
    perform seru24.write_log('warning', 'chat', 'message_rejected', 'Pesan grup ditolak',
                             jsonb_build_object('code', v_code, 'conversation_id', p_conversation_id),
                             case v_code when 'rate_limited' then 429 when 'stale_key' then 409
                                         when 'stale_epoch' then 409 else 403 end);
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  update seru24.conversations
     set last_seq = last_seq + 1, last_message_at = now()
   where id = p_conversation_id
  returning * into v_conversation;

  insert into seru24.messages
    (conversation_id, sender_id, seq, client_msg_id, kind, ciphertext, nonce,
     sender_key_version, recipient_key_version, key_epoch, reply_to, attachment_id, offline_sent_at, expires_at)
  values
    (p_conversation_id, v_user, v_conversation.last_seq, p_client_msg_id, p_kind, p_ciphertext, p_nonce,
     p_sender_key_version, null, p_key_epoch, p_reply_to, p_attachment_id, v_offline,
     case when v_conversation.disappear_after_seconds is not null
          then now() + make_interval(secs => v_conversation.disappear_after_seconds) end)
  returning * into v_message;

  update seru24.conversation_members set last_read_seq = v_message.seq
   where conversation_id = p_conversation_id and user_id = v_user;
  update seru24.user_stats
     set messages_sent = messages_sent + 1, last_active_at = now()
   where user_id = v_user;

  return jsonb_build_object('ok', true, 'id', v_message.id, 'seq', v_message.seq,
                            'created_at', v_message.created_at, 'offline_sent_at', v_message.offline_sent_at,
                            'expires_at', v_message.expires_at);
end;
$$;

revoke all on function public.seru24_send_group_message(uuid, uuid, text, text, smallint, int, uuid, timestamptz, text, uuid)
  from public, anon;
grant execute on function public.seru24_send_group_message(uuid, uuid, text, text, smallint, int, uuid, timestamptz, text, uuid)
  to authenticated;

commit;
