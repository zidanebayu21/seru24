-- seru24: seru24_create_group menerima conversation_id buatan klien.
-- Alasan: conversation_id menjadi salt HKDF envelope dan masuk AAD (doc/group.md), jadi klien harus sudah
-- tahu id-nya sebelum membungkus group key dan mengenkripsi nama grup. Server tetap menolak id yang sudah ada.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130100000_seru24_groups.sql.
-- Rujukan: OWASP ASVS V6.3.1 (UUID v4 dari CSPRNG klien), V4.2.1 (id yang bentrok ditolak, tidak menimpa).

begin;

drop function public.seru24_create_group(text, text, text, jsonb);

create function public.seru24_create_group(
  p_conversation_id uuid, p_name_ciphertext text, p_name_nonce text, p_key_check text, p_envelopes jsonb
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_max int := 256;
  v_code text;
begin
  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when p_conversation_id is null
      or exists (select 1 from seru24.conversations c where c.id = p_conversation_id) then 'invalid_input'
    when p_name_ciphertext is null or char_length(p_name_ciphertext) not between 1 and 512
      or p_name_nonce !~ '^[A-Za-z0-9+/]{16}$'
      or p_key_check !~ '^[A-Za-z0-9+/]{43}=$' then 'invalid_input'
    when not seru24.rate_limit_ok('create_group', 10, interval '1 hour') then 'rate_limited'
    else seru24.group_envelope_code(v_user, p_envelopes, 2, v_max)
  end;

  if v_code is null then
    v_code := case
      when not exists (select 1 from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e
                        where e.member_id = v_user) then 'invalid_envelopes'
      when exists (select 1 from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e
                    where e.member_id <> v_user and seru24.is_blocked_between(v_user, e.member_id)) then 'unavailable'
      else null
    end;
  end if;

  if v_code is not null then
    perform seru24.write_log('warning', 'chat', 'group_rejected', 'Pembuatan grup ditolak',
                             jsonb_build_object('code', v_code), case v_code when 'rate_limited' then 429 else 403 end);
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  insert into seru24.conversations (id, kind, direct_key, status, requested_by, key_epoch)
  values (p_conversation_id, 'group', null, 'accepted', v_user, 1);

  insert into seru24.group_info (conversation_id, name_ciphertext, name_nonce, name_epoch, created_by)
  values (p_conversation_id, p_name_ciphertext, p_name_nonce, 1, v_user);

  insert into seru24.conversation_members (conversation_id, user_id, role, added_by, joined_epoch)
  select p_conversation_id, e.member_id, case when e.member_id = v_user then 'owner' else 'member' end, v_user, 1
  from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e;

  insert into seru24.group_key_epochs (conversation_id, key_epoch, key_check, created_by, reason)
  values (p_conversation_id, 1, p_key_check, v_user, 'create');
  perform seru24.insert_group_envelopes(p_conversation_id, 1, v_user, p_envelopes);

  perform seru24.write_log('notice', 'key', 'group_created', 'Grup dibuat',
                           jsonb_build_object('conversation_id', p_conversation_id));
  perform seru24.notify_group(p_conversation_id, 'group_update');
  return jsonb_build_object('ok', true, 'conversation_id', p_conversation_id);
end;
$$;

revoke all on function public.seru24_create_group(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.seru24_create_group(uuid, text, text, text, jsonb) to authenticated;

commit;
