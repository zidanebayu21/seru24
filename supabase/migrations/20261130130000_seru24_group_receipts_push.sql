-- seru24: tanda baca (centang dua) dan push notifikasi untuk grup.
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261130120000_seru24_group_offline_column_fix.sql.
-- Semua fungsi yang diubah memakai signature dan tipe kembalian yang SAMA dengan yang sudah ada (create or replace),
-- jadi hak akses tidak berubah. Dry run lokal disarankan sebelum dijalankan (lihat README, "Dry run migrasi").
--
-- Rujukan keamanan (OWASP ASVS 4.0.3):
--  - V4.1.3 / V4.2.1: hanya anggota aktif yang boleh membaca status baca; hanya anggota yang mengizinkan
--    tanda baca (user_settings.send_read_receipts) yang ikut dihitung (V8.3, privasi).
--  - V11.1.4: siaran 'read' dibatasi untuk grup <= 100 anggota agar satu panggilan tidak memicu ratusan siaran.
--  - Push tidak membawa isi pesan (E2EE); anggota yang membisukan grup atau memblokir pengirim tidak diberi push.

begin;

-- ---------------------------------------------------------------------------
-- 1. Status baca anggota lain (hanya yang mengizinkan tanda baca)
-- ---------------------------------------------------------------------------
create function public.seru24_group_read_seqs(p_conversation_id uuid)
returns table (user_id uuid, last_read_seq bigint)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  if seru24.group_role(p_conversation_id, v_user) is null then
    return;
  end if;
  return query
    select m.user_id, m.last_read_seq
    from seru24.conversation_members m
    join seru24.user_settings s on s.user_id = m.user_id and s.send_read_receipts
    where m.conversation_id = p_conversation_id and m.deleted_at is null and m.user_id <> v_user;
end;
$$;

revoke all on function public.seru24_group_read_seqs(uuid) from public, anon;
grant execute on function public.seru24_group_read_seqs(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. mark_read: grup ikut menyiarkan 'read' ke anggota lain (klien lalu memuat ulang status baca)
-- ---------------------------------------------------------------------------
create or replace function public.seru24_mark_read(p_conversation_id uuid, p_seq bigint) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_seq bigint;
  v_peer uuid;
  v_member uuid;
  v_payload jsonb;
begin
  update seru24.conversation_members m
     set last_read_seq = greatest(m.last_read_seq,
                                  least(p_seq, (select c.last_seq from seru24.conversations c where c.id = p_conversation_id)))
   where m.conversation_id = p_conversation_id and m.user_id = v_user
  returning m.last_read_seq into v_seq;

  if v_seq is null
     or not (select s.send_read_receipts from seru24.user_settings s where s.user_id = v_user) then
    return;
  end if;

  v_payload := jsonb_build_object('conversation_id', p_conversation_id, 'user_id', v_user, 'seq', v_seq);

  if exists (select 1 from seru24.conversations c where c.id = p_conversation_id and c.kind = 'group') then
    if seru24.active_group_members(p_conversation_id) <= 100 then
      for v_member in
        select m.user_id from seru24.conversation_members m
         where m.conversation_id = p_conversation_id and m.deleted_at is null and m.user_id <> v_user
      loop
        perform realtime.send(v_payload, 'read', 'user:' || v_member::text, true);
      end loop;
    end if;
    return;
  end if;

  v_peer := seru24.peer_of(p_conversation_id, v_user);
  perform realtime.send(v_payload, 'read', 'user:' || v_peer::text, true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Target push: grup = semua anggota aktif selain pengirim (kecuali yang membisukan atau memblokir pengirim)
-- ---------------------------------------------------------------------------
create or replace function public.seru24_push_targets_for_message(
  p_sender uuid, p_conversation_id uuid, p_message_id uuid
) returns table (token text, platform text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_peer uuid;
begin
  if p_sender is null or p_conversation_id is null or p_message_id is null then
    return;
  end if;
  if not seru24.is_member(p_conversation_id, p_sender) then
    return;
  end if;
  if not exists (
    select 1 from seru24.messages msg
    where msg.id = p_message_id
      and msg.conversation_id = p_conversation_id
      and msg.sender_id = p_sender
      and msg.deleted_at is null
      and msg.created_at > now() - interval '5 minutes'
  ) then
    return;
  end if;

  if exists (select 1 from seru24.conversations c where c.id = p_conversation_id and c.kind = 'group') then
    return query
      select pt.token::text, pt.platform::text
      from seru24.push_tokens pt
      join seru24.conversation_members cm
        on cm.user_id = pt.user_id and cm.conversation_id = p_conversation_id and cm.deleted_at is null and not cm.muted
      join seru24.profiles p on p.id = pt.user_id and p.banned_at is null
      where pt.user_id <> p_sender
        and pt.deleted_at is null
        and pt.platform in ('android', 'ios')
        and not exists (select 1 from seru24.user_blocks b
                         where b.deleted_at is null and b.blocker_id = pt.user_id and b.blocked_id = p_sender)
      limit 500;
    return;
  end if;

  v_peer := seru24.peer_of(p_conversation_id, p_sender);
  if v_peer is null
     or not exists (select 1 from seru24.profiles p where p.id = v_peer and p.banned_at is null)
     or seru24.is_blocked_between(p_sender, v_peer)
     or exists (select 1 from seru24.conversation_members cm
                where cm.conversation_id = p_conversation_id and cm.user_id = v_peer and cm.muted) then
    return;
  end if;

  return query
    select pt.token::text, pt.platform::text
    from seru24.push_tokens pt
    where pt.user_id = v_peer
      and pt.deleted_at is null
      and pt.platform in ('android', 'ios');
end;
$$;

revoke all on all functions in schema seru24 from public, anon, authenticated;

commit;
