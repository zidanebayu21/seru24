-- seru24: grup chat E2EE (group key terbungkus per anggota, rotasi per epoch).
-- Sumber rancangan: doc/group.md
-- Dijalankan MANUAL oleh pemilik proyek, setelah 20261120100000_seru24_offline_sent_at.sql.
--
-- Pola keamanan (OWASP ASVS 4.0.3):
--  - V4.1.1/V4.1.3: hak invite/keluarkan/rotasi ditentukan conversation_members.role dan dicek di setiap RPC;
--    kepemilikan kunci bukan dasar hak akses.
--  - V4.2.1: envelope hanya bisa dibaca pemiliknya; semua RPC mengecek keanggotaan aktif.
--  - V6.4.1/V6.4.2: group key tidak pernah ada dalam bentuk polos di server; server hanya menyimpan envelope
--    (AES-256-GCM, NIST SP 800-38D) dan key_check (HMAC-SHA256, RFC 2104) yang dicocokkan di perangkat admin.
--  - V6.3.1: token undangan acak 256 bit; hanya SHA-256-nya yang disimpan (OWASP Top 10 A02).
--  - Seperti RPC lain: penolakan yang perlu dihitung dikembalikan sebagai kode, bukan exception.
--
-- Yang BELUM didukung grup (tahap berikutnya): lampiran/file, pesan terjadwal, push notifikasi, tanda terbaca.

begin;

-- ===========================================================================
-- 1. Perubahan tabel yang ada
-- ===========================================================================

alter table seru24.conversations
  add column kind             varchar(6) not null default 'direct' check (kind in ('direct', 'group')),
  add column key_epoch        int not null default 0 check (key_epoch >= 0),
  add column rotation_needed  boolean not null default false,
  alter column direct_key drop not null,
  add constraint conversations_kind_chk check (
    (kind = 'direct' and direct_key is not null) or (kind = 'group' and direct_key is null));

alter table seru24.conversation_members
  add column role          varchar(6) not null default 'member' check (role in ('owner', 'admin', 'member')),
  add column added_by      uuid references seru24.profiles (id) on delete set null,
  add column joined_epoch  int not null default 0 check (joined_epoch >= 0);

-- tepat satu owner aktif per grup
create unique index conversation_members_one_owner_idx
  on seru24.conversation_members (conversation_id) where role = 'owner' and deleted_at is null;

alter table seru24.messages
  add column key_epoch int check (key_epoch >= 1),
  alter column recipient_key_version drop not null;

-- ===========================================================================
-- 2. Tabel baru
-- ===========================================================================

-- 2.1 group_info (nama terenkripsi dengan msg_key epoch name_epoch)
create table seru24.group_info (
  conversation_id  uuid primary key references seru24.conversations (id) on delete cascade,
  name_ciphertext  varchar(512) not null,
  name_nonce       varchar(16) not null check (char_length(name_nonce) = 16),
  name_epoch       int not null check (name_epoch >= 1),
  avatar_path      varchar(128),
  created_by       uuid references seru24.profiles (id) on delete set null,
  max_members      smallint not null default 256 check (max_members between 3 and 1024),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- 2.2 group_key_epochs (satu baris per generasi group key; key_check = HMAC-SHA256 base64)
create table seru24.group_key_epochs (
  conversation_id  uuid not null references seru24.conversations (id) on delete cascade,
  key_epoch        int not null check (key_epoch >= 1),
  key_check        varchar(44) not null check (char_length(key_check) = 44),
  created_by       uuid references seru24.profiles (id) on delete set null,
  reason           varchar(8) not null check (reason in ('create', 'remove', 'leave', 'manual')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  primary key (conversation_id, key_epoch)
);

-- 2.3 group_key_envelopes (group key dibungkus per anggota per epoch)
create table seru24.group_key_envelopes (
  conversation_id        uuid not null,
  key_epoch              int not null,
  member_id              uuid not null,
  wrapped_key            varchar(64) not null check (char_length(wrapped_key) = 64),
  nonce                  varchar(16) not null check (char_length(nonce) = 16),
  wrapped_by             uuid references seru24.profiles (id) on delete set null,
  sender_key_version     smallint not null check (sender_key_version >= 1),
  recipient_key_version  smallint not null check (recipient_key_version >= 1),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  primary key (conversation_id, key_epoch, member_id),
  foreign key (conversation_id, key_epoch)
    references seru24.group_key_epochs (conversation_id, key_epoch) on delete cascade,
  foreign key (conversation_id, member_id)
    references seru24.conversation_members (conversation_id, user_id) on delete cascade
);
create index group_key_envelopes_member_idx on seru24.group_key_envelopes (member_id);

-- 2.4 group_invites (token asli hanya ada di link; revoked_at berperan sebagai soft delete)
create table seru24.group_invites (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references seru24.conversations (id) on delete cascade,
  token_hash       varchar(64) not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by       uuid references seru24.profiles (id) on delete set null,
  expires_at       timestamptz not null,
  max_uses         smallint check (max_uses between 1 and 1000),
  use_count        smallint not null default 0 check (use_count >= 0),
  revoked_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index group_invites_conversation_idx on seru24.group_invites (conversation_id);

-- 2.5 group_join_requests (masuk lewat link menunggu admin online untuk membungkus group key)
create table seru24.group_join_requests (
  conversation_id  uuid not null references seru24.conversations (id) on delete cascade,
  user_id          uuid not null references seru24.profiles (id) on delete cascade,
  invite_id        uuid references seru24.group_invites (id) on delete set null,
  status           varchar(8) not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by       uuid references seru24.profiles (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'group_info', 'group_key_epochs', 'group_key_envelopes', 'group_invites', 'group_join_requests'
  ] loop
    execute format('alter table seru24.%I enable row level security', v_table);
    execute format('create trigger %I before update on seru24.%I for each row execute function seru24.set_updated_at()',
                   v_table || '_set_updated_at', v_table);
  end loop;
end;
$$;

revoke all on all tables in schema seru24 from public, anon, authenticated;

-- bentuk satu envelope pada payload JSON dari klien
create type seru24.group_envelope as (
  member_id              uuid,
  wrapped_key            text,
  nonce                  text,
  sender_key_version     smallint,
  recipient_key_version  smallint
);

-- ===========================================================================
-- 3. Fungsi bantu (schema seru24, tidak bisa dipanggil client)
-- ===========================================================================

-- peran anggota aktif di grup; null = bukan anggota / bukan grup / grup dihapus
create function seru24.group_role(p_conversation uuid, p_user uuid) returns text
language sql stable
set search_path = ''
as $$
  select m.role::text
  from seru24.conversation_members m
  join seru24.conversations c on c.id = m.conversation_id
  where m.conversation_id = p_conversation and m.user_id = p_user
    and m.deleted_at is null and c.deleted_at is null and c.kind = 'group'
$$;

create function seru24.is_group_admin(p_conversation uuid, p_user uuid) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(seru24.group_role(p_conversation, p_user) in ('owner', 'admin'), false)
$$;

create function seru24.active_group_members(p_conversation uuid) returns bigint
language sql stable
set search_path = ''
as $$
  select count(*) from seru24.conversation_members m
  where m.conversation_id = p_conversation and m.deleted_at is null
$$;

-- Beri tahu anggota aktif (dan p_extra_user, mis. yang baru dikeluarkan) agar klien memuat ulang data grup.
create function seru24.notify_group(p_conversation uuid, p_event text, p_extra_user uuid default null) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_target uuid;
begin
  for v_target in
    select m.user_id from seru24.conversation_members m
     where m.conversation_id = p_conversation and m.deleted_at is null
    union
    select p_extra_user where p_extra_user is not null
  loop
    perform realtime.send(jsonb_build_object('conversation_id', p_conversation),
                          p_event, 'user:' || v_target::text, true);
  end loop;
end;
$$;

-- null = envelope valid. Memeriksa bentuk, duplikat, profil aktif, dan versi kunci; tidak memeriksa keanggotaan.
create function seru24.group_envelope_code(p_actor uuid, p_envelopes jsonb, p_min int, p_max int) returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_total int;
  v_distinct int;
  v_shape int;
  v_keys int;
begin
  if p_envelopes is null or jsonb_typeof(p_envelopes) <> 'array'
     or jsonb_array_length(p_envelopes) not between p_min and p_max then
    return 'invalid_envelopes';
  end if;

  select count(*), count(distinct e.member_id),
         count(*) filter (where e.member_id is not null
                            and e.wrapped_key ~ '^[A-Za-z0-9+/]{64}$'
                            and e.nonce ~ '^[A-Za-z0-9+/]{16}$'
                            and e.sender_key_version is not null
                            and e.recipient_key_version is not null),
         count(*) filter (where seru24.is_active_profile(e.member_id)
                            and seru24.key_valid(p_actor, e.sender_key_version)
                            and seru24.key_valid(e.member_id, e.recipient_key_version))
    into v_total, v_distinct, v_shape, v_keys
    from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e;

  if v_distinct <> v_total or v_shape <> v_total then
    return 'invalid_envelopes';
  end if;
  if v_keys <> v_total then
    return 'stale_key';
  end if;
  return null;
end;
$$;

create function seru24.insert_group_envelopes(p_conversation uuid, p_epoch int, p_actor uuid, p_envelopes jsonb)
returns void
language sql
set search_path = ''
as $$
  insert into seru24.group_key_envelopes
    (conversation_id, key_epoch, member_id, wrapped_key, nonce, wrapped_by, sender_key_version, recipient_key_version)
  select p_conversation, p_epoch, e.member_id, e.wrapped_key, e.nonce, p_actor,
         e.sender_key_version, e.recipient_key_version
  from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e
$$;

-- Naikkan epoch: envelope baru harus mencakup PERSIS semua anggota aktif (kecuali p_excluding).
-- Pemanggil wajib sudah mengunci baris conversations (for update) dan mengecek peran admin.
-- null = berhasil, selain itu kode penolakan.
create function seru24.apply_group_rotation(
  p_conversation uuid, p_actor uuid, p_new_epoch int, p_key_check text,
  p_envelopes jsonb, p_reason text, p_excluding uuid default null
) returns text
language plpgsql
set search_path = ''
as $$
declare
  v_epoch int;
  v_members int;
  v_matched int;
  v_code text;
begin
  select c.key_epoch into v_epoch from seru24.conversations c where c.id = p_conversation;
  -- mencegah dua admin merotasi bersamaan
  if p_new_epoch is distinct from v_epoch + 1 then
    return 'epoch_conflict';
  end if;
  if p_key_check is null or p_key_check !~ '^[A-Za-z0-9+/]{43}=$' then
    return 'invalid_key_check';
  end if;
  v_code := seru24.group_envelope_code(p_actor, p_envelopes, 1, 1024);
  if v_code is not null then
    return v_code;
  end if;

  select count(*) into v_members
    from seru24.conversation_members m
   where m.conversation_id = p_conversation and m.deleted_at is null and m.user_id is distinct from p_excluding;
  select count(*) into v_matched
    from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e
   where exists (select 1 from seru24.conversation_members m
                  where m.conversation_id = p_conversation and m.user_id = e.member_id
                    and m.deleted_at is null and m.user_id is distinct from p_excluding);
  if v_members <> v_matched or v_members <> jsonb_array_length(p_envelopes) then
    return 'member_mismatch';
  end if;

  insert into seru24.group_key_epochs (conversation_id, key_epoch, key_check, created_by, reason)
  values (p_conversation, p_new_epoch, p_key_check, p_actor, p_reason);
  perform seru24.insert_group_envelopes(p_conversation, p_new_epoch, p_actor, p_envelopes);
  update seru24.conversations set key_epoch = p_new_epoch, rotation_needed = false where id = p_conversation;
  return null;
end;
$$;

-- Penjaga konsistensi pesan: direct tidak boleh membawa key_epoch, grup wajib memakai epoch aktif.
create function seru24.messages_kind_guard() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_conversation seru24.conversations%rowtype;
begin
  select * into v_conversation from seru24.conversations c where c.id = new.conversation_id;
  if v_conversation.kind = 'group' then
    if new.key_epoch is distinct from v_conversation.key_epoch or new.recipient_key_version is not null then
      raise exception 'pesan grup wajib memakai key_epoch aktif' using errcode = '23514';
    end if;
  elsif new.key_epoch is not null or new.recipient_key_version is null then
    raise exception 'pesan direct wajib recipient_key_version tanpa key_epoch' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger messages_kind_guard
  before insert on seru24.messages
  for each row execute function seru24.messages_kind_guard();

-- ===========================================================================
-- 4. Perbaikan fungsi direct yang terdampak (signature sama, hak akses tetap)
-- ===========================================================================

-- payload ikut membawa key_epoch; anggota grup juga menerima lewat channel "user:<id>"
create or replace function seru24.broadcast_message() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_member record;
  v_payload jsonb := jsonb_build_object(
    'id', new.id, 'conversation_id', new.conversation_id, 'sender_id', new.sender_id,
    'seq', new.seq, 'client_msg_id', new.client_msg_id, 'kind', new.kind,
    'ciphertext', new.ciphertext, 'nonce', new.nonce,
    'sender_key_version', new.sender_key_version, 'recipient_key_version', new.recipient_key_version,
    'key_epoch', new.key_epoch,
    'reply_to', new.reply_to, 'created_at', new.created_at, 'offline_sent_at', new.offline_sent_at,
    'edited_at', new.edited_at, 'deleted_at', new.deleted_at, 'expires_at', new.expires_at);
begin
  for v_member in
    select m.user_id from seru24.conversation_members m
     where m.conversation_id = new.conversation_id and m.deleted_at is null
  loop
    perform realtime.send(v_payload,
                          case when tg_op = 'INSERT' then 'message_new' else 'message_update' end,
                          'user:' || v_member.user_id::text,
                          true);
  end loop;
  return null;
end;
$$;

-- daftar chat 1-ke-1 saja; grup lewat seru24_list_groups
-- (drop dulu: tipe kembalian di database bisa berbeda dari file migrasi; hak akses diberikan ulang di bawah)
drop function if exists public.seru24_list_conversations(int, int, uuid);

create function public.seru24_list_conversations(
  p_limit int default null,
  p_offset int default 0,
  p_id uuid default null
)
returns table (
  id uuid, status text, requested_by uuid, last_message_at timestamptz, unread bigint,
  muted boolean, archived boolean, pinned boolean,
  peer_id uuid, peer_username text, peer_display_name text, peer_blocked boolean
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  return query
    select c.id, c.status::text, c.requested_by, c.last_message_at,
           greatest(c.last_seq - m.last_read_seq, 0),
           m.muted, m.archived, m.pinned,
           p.id, p.username::text, p.display_name::text,
           exists (select 1 from seru24.user_blocks b
                   where b.blocker_id = v_user and b.blocked_id = p.id and b.deleted_at is null)
    from seru24.conversation_members m
    join seru24.conversations c on c.id = m.conversation_id and c.deleted_at is null and c.kind = 'direct'
    join seru24.conversation_members pm on pm.conversation_id = c.id and pm.user_id <> v_user
    join seru24.profiles p on p.id = pm.user_id
    where m.user_id = v_user and m.deleted_at is null
      and (p_id is null or c.id = p_id)
    order by m.pinned desc, c.last_message_at desc nulls last, c.id
    limit least(coalesce(p_limit, 500), 500)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

-- pesan chat 1-ke-1 saja; grup lewat seru24_get_group_messages (membawa key_epoch)
drop function if exists public.seru24_get_messages(uuid, bigint, bigint, int);

create function public.seru24_get_messages(
  p_conversation_id uuid, p_after_seq bigint default null, p_before_seq bigint default null, p_limit int default 50
)
returns table (
  id uuid, conversation_id uuid, sender_id uuid, seq bigint, client_msg_id uuid, kind text,
  ciphertext text, nonce text, sender_key_version smallint, recipient_key_version smallint,
  reply_to uuid, created_at timestamptz, offline_sent_at timestamptz,
  edited_at timestamptz, deleted_at timestamptz, expires_at timestamptz
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if not seru24.is_member(p_conversation_id, v_user)
     or exists (select 1 from seru24.conversations c where c.id = p_conversation_id and c.kind <> 'direct') then
    return;
  end if;
  return query
    select m.id, m.conversation_id, m.sender_id, m.seq, m.client_msg_id, m.kind::text,
           m.ciphertext, m.nonce::text, m.sender_key_version, m.recipient_key_version,
           m.reply_to, m.created_at, m.offline_sent_at, m.edited_at, m.deleted_at, m.expires_at
    from seru24.messages m
    where m.conversation_id = p_conversation_id
      and (m.expires_at is null or m.expires_at > now())
      and (p_after_seq is null or m.seq > p_after_seq)
      and (p_before_seq is null or m.seq < p_before_seq)
    order by case when p_after_seq is not null then m.seq end asc,
             case when p_after_seq is null then m.seq end desc
    limit v_limit;
end;
$$;

-- tanda terbaca hanya dikirim di chat 1-ke-1 (grup: hanya memperbarui penghitung belum dibaca)
create or replace function public.seru24_mark_read(p_conversation_id uuid, p_seq bigint) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_seq bigint;
  v_peer uuid;
begin
  update seru24.conversation_members m
     set last_read_seq = greatest(m.last_read_seq,
                                  least(p_seq, (select c.last_seq from seru24.conversations c where c.id = p_conversation_id)))
   where m.conversation_id = p_conversation_id and m.user_id = v_user
  returning m.last_read_seq into v_seq;

  if v_seq is null
     or exists (select 1 from seru24.conversations c where c.id = p_conversation_id and c.kind <> 'direct') then
    return;
  end if;

  if (select s.send_read_receipts from seru24.user_settings s where s.user_id = v_user) then
    v_peer := seru24.peer_of(p_conversation_id, v_user);
    perform realtime.send(jsonb_build_object('conversation_id', p_conversation_id, 'user_id', v_user, 'seq', v_seq),
                          'read', 'user:' || v_peer::text, true);
  end if;
end;
$$;

-- ===========================================================================
-- 5. RPC grup untuk client (schema public, prefix seru24_)
-- ===========================================================================

-- p_envelopes: [{member_id, wrapped_key, nonce, sender_key_version, recipient_key_version}], wajib mencakup pembuat.
create function public.seru24_create_group(
  p_name_ciphertext text, p_name_nonce text, p_key_check text, p_envelopes jsonb
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_max int := 256;
  v_code text;
  v_conversation uuid;
begin
  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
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

  insert into seru24.conversations (kind, direct_key, status, requested_by, key_epoch)
  values ('group', null, 'accepted', v_user, 1)
  returning id into v_conversation;

  insert into seru24.group_info (conversation_id, name_ciphertext, name_nonce, name_epoch, created_by)
  values (v_conversation, p_name_ciphertext, p_name_nonce, 1, v_user);

  insert into seru24.conversation_members (conversation_id, user_id, role, added_by, joined_epoch)
  select v_conversation, e.member_id, case when e.member_id = v_user then 'owner' else 'member' end, v_user, 1
  from jsonb_populate_recordset(null::seru24.group_envelope, p_envelopes) e;

  insert into seru24.group_key_epochs (conversation_id, key_epoch, key_check, created_by, reason)
  values (v_conversation, 1, p_key_check, v_user, 'create');
  perform seru24.insert_group_envelopes(v_conversation, 1, v_user, p_envelopes);

  perform seru24.write_log('notice', 'key', 'group_created', 'Grup dibuat',
                           jsonb_build_object('conversation_id', v_conversation));
  perform seru24.notify_group(v_conversation, 'group_update');
  return jsonb_build_object('ok', true, 'conversation_id', v_conversation);
end;
$$;

create function public.seru24_list_groups(p_limit int default null, p_offset int default 0, p_id uuid default null)
returns table (
  id uuid, role text, key_epoch int, joined_epoch int, rotation_needed boolean,
  name_ciphertext text, name_nonce text, name_epoch int, avatar_path text, member_count bigint,
  last_message_at timestamptz, unread bigint, muted boolean, archived boolean, pinned boolean
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  return query
    select c.id, m.role::text, c.key_epoch, m.joined_epoch, c.rotation_needed,
           g.name_ciphertext::text, g.name_nonce::text, g.name_epoch, g.avatar_path::text,
           seru24.active_group_members(c.id),
           c.last_message_at, greatest(c.last_seq - m.last_read_seq, 0),
           m.muted, m.archived, m.pinned
    from seru24.conversation_members m
    join seru24.conversations c on c.id = m.conversation_id and c.deleted_at is null and c.kind = 'group'
    join seru24.group_info g on g.conversation_id = c.id
    where m.user_id = v_user and m.deleted_at is null
      and (p_id is null or c.id = p_id)
    order by m.pinned desc, c.last_message_at desc nulls last, c.id
    limit least(coalesce(p_limit, 500), 500)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

create function public.seru24_get_group_members(p_conversation_id uuid)
returns table (user_id uuid, username text, display_name text, role text, joined_at timestamptz)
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
    select m.user_id, p.username::text, p.display_name::text, m.role::text, m.joined_at
    from seru24.conversation_members m
    join seru24.profiles p on p.id = m.user_id
    where m.conversation_id = p_conversation_id and m.deleted_at is null
    order by m.joined_at, m.user_id;
end;
$$;

-- Semua envelope milik pemanggil (satu per epoch sejak ia bergabung), beserta key_check untuk dicocokkan di klien.
create function public.seru24_get_group_envelopes(p_conversation_id uuid)
returns table (
  key_epoch int, key_check text, wrapped_key text, nonce text, wrapped_by uuid,
  sender_key_version smallint, recipient_key_version smallint
)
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
    select e.key_epoch, ep.key_check::text, e.wrapped_key::text, e.nonce::text, e.wrapped_by,
           e.sender_key_version, e.recipient_key_version
    from seru24.group_key_envelopes e
    join seru24.group_key_epochs ep
      on ep.conversation_id = e.conversation_id and ep.key_epoch = e.key_epoch
    where e.conversation_id = p_conversation_id and e.member_id = v_user
    order by e.key_epoch;
end;
$$;

-- Kunci publik aktif tiap anggota; hanya admin/owner (untuk membungkus ulang saat rotasi).
create function public.seru24_get_group_member_keys(p_conversation_id uuid)
returns table (user_id uuid, key_version smallint, public_key text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  if not seru24.is_group_admin(p_conversation_id, v_user) then
    return;
  end if;
  return query
    select distinct on (m.user_id) m.user_id, k.key_version, k.public_key::text
    from seru24.conversation_members m
    join seru24.user_keys k on k.user_id = m.user_id and k.revoked_at is null and k.deleted_at is null
    where m.conversation_id = p_conversation_id and m.deleted_at is null
    order by m.user_id, k.key_version desc;
end;
$$;

-- Undang langsung, atau menyetujui permintaan join (jika ada yang pending). Satu envelope untuk anggota baru.
create function public.seru24_add_group_member(
  p_conversation_id uuid, p_user uuid, p_key_epoch int,
  p_wrapped_key text, p_nonce text, p_sender_key_version smallint, p_recipient_key_version smallint
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_conversation seru24.conversations%rowtype;
  v_envelopes jsonb := jsonb_build_array(jsonb_build_object(
    'member_id', p_user, 'wrapped_key', p_wrapped_key, 'nonce', p_nonce,
    'sender_key_version', p_sender_key_version, 'recipient_key_version', p_recipient_key_version));
  v_code text;
  v_invite uuid;
begin
  select * into v_conversation from seru24.conversations c
   where c.id = p_conversation_id and c.kind = 'group' and c.deleted_at is null
   for update;

  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when v_conversation.id is null or not seru24.is_group_admin(p_conversation_id, v_user) then 'forbidden'
    when p_key_epoch is distinct from v_conversation.key_epoch then 'epoch_conflict'
    when seru24.is_blocked_between(v_user, p_user) or not seru24.is_active_profile(p_user) then 'unavailable'
    when seru24.group_role(p_conversation_id, p_user) is not null then 'already_member'
    when seru24.active_group_members(p_conversation_id) >=
         (select g.max_members from seru24.group_info g where g.conversation_id = p_conversation_id) then 'group_full'
    when not seru24.rate_limit_ok('group_member', 30, interval '1 hour') then 'rate_limited'
    else seru24.group_envelope_code(v_user, v_envelopes, 1, 1)
  end;

  if v_code is not null then
    perform seru24.write_log('warning', 'chat', 'group_member_rejected', 'Penambahan anggota ditolak',
                             jsonb_build_object('code', v_code, 'conversation_id', p_conversation_id),
                             case v_code when 'rate_limited' then 429 when 'epoch_conflict' then 409 else 403 end);
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  -- anggota baru hanya membaca sejak epoch ini; penghitung belum dibaca dimulai dari pesan terakhir
  insert into seru24.conversation_members
    (conversation_id, user_id, role, added_by, joined_epoch, last_read_seq)
  values (p_conversation_id, p_user, 'member', v_user, v_conversation.key_epoch, v_conversation.last_seq)
  on conflict (conversation_id, user_id) do update
    set deleted_at = null, role = 'member', added_by = excluded.added_by, joined_epoch = excluded.joined_epoch,
        last_read_seq = excluded.last_read_seq, joined_at = now(),
        muted = false, archived = false, pinned = false;
  perform seru24.insert_group_envelopes(p_conversation_id, v_conversation.key_epoch, v_user, v_envelopes);

  update seru24.group_join_requests r set status = 'approved', decided_by = v_user
   where r.conversation_id = p_conversation_id and r.user_id = p_user and r.status = 'pending'
  returning r.invite_id into v_invite;
  if v_invite is not null then
    update seru24.group_invites set use_count = use_count + 1 where id = v_invite;
  end if;

  perform seru24.write_log('notice', 'security', 'group_member_added', 'Anggota grup ditambahkan',
                           jsonb_build_object('conversation_id', p_conversation_id, 'target', p_user));
  perform seru24.notify_group(p_conversation_id, 'group_update');
  return jsonb_build_object('ok', true);
end;
$$;

-- Keluarkan anggota + rotasi kunci dalam satu transaksi. owner bisa mengeluarkan siapa pun selain dirinya;
-- admin hanya bisa mengeluarkan member. p_envelopes: untuk semua anggota yang TERSISA.
create function public.seru24_remove_group_member(
  p_conversation_id uuid, p_user uuid, p_new_epoch int, p_key_check text, p_envelopes jsonb
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_conversation uuid;
  v_actor_role text := seru24.group_role(p_conversation_id, v_user);
  v_target_role text := seru24.group_role(p_conversation_id, p_user);
  v_code text;
begin
  select c.id into v_conversation from seru24.conversations c
   where c.id = p_conversation_id and c.kind = 'group' and c.deleted_at is null
   for update;

  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when v_conversation is null or v_actor_role is null or v_actor_role not in ('owner', 'admin') then 'forbidden'
    when v_target_role is null then 'not_member'
    when p_user = v_user or v_target_role = 'owner' or (v_actor_role = 'admin' and v_target_role = 'admin') then 'forbidden'
    when not seru24.rate_limit_ok('group_member', 30, interval '1 hour') then 'rate_limited'
    else seru24.apply_group_rotation(p_conversation_id, v_user, p_new_epoch, p_key_check, p_envelopes, 'remove', p_user)
  end;

  if v_code is not null then
    perform seru24.write_log('warning', 'chat', 'group_member_rejected', 'Pengeluaran anggota ditolak',
                             jsonb_build_object('code', v_code, 'conversation_id', p_conversation_id),
                             case v_code when 'rate_limited' then 429 when 'epoch_conflict' then 409 else 403 end);
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  update seru24.conversation_members set deleted_at = now()
   where conversation_id = p_conversation_id and user_id = p_user;
  delete from seru24.group_key_envelopes where conversation_id = p_conversation_id and member_id = p_user;

  perform seru24.write_log('notice', 'security', 'group_member_removed', 'Anggota grup dikeluarkan',
                           jsonb_build_object('conversation_id', p_conversation_id, 'target', p_user));
  perform seru24.notify_group(p_conversation_id, 'group_update', p_user);
  return jsonb_build_object('ok', true);
end;
$$;

-- Keluar dari grup. Kunci belum dirotasi: rotation_needed = true sampai admin memanggil seru24_rotate_group_key.
create function public.seru24_leave_group(p_conversation_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_role text := seru24.group_role(p_conversation_id, v_user);
  v_others bigint;
begin
  if v_role is null then
    return jsonb_build_object('ok', false, 'code', 'not_member');
  end if;

  perform 1 from seru24.conversations c where c.id = p_conversation_id for update;
  v_others := seru24.active_group_members(p_conversation_id) - 1;
  if v_role = 'owner' and v_others > 0 then
    return jsonb_build_object('ok', false, 'code', 'owner_must_transfer');
  end if;

  update seru24.conversation_members set deleted_at = now()
   where conversation_id = p_conversation_id and user_id = v_user;
  delete from seru24.group_key_envelopes where conversation_id = p_conversation_id and member_id = v_user;

  if v_others = 0 then
    update seru24.conversations set deleted_at = now() where id = p_conversation_id;
  else
    update seru24.conversations set rotation_needed = true where id = p_conversation_id;
    perform seru24.notify_group(p_conversation_id, 'group_update', v_user);
  end if;

  perform seru24.write_log('info', 'chat', 'group_left', 'Keluar dari grup',
                           jsonb_build_object('conversation_id', p_conversation_id));
  return jsonb_build_object('ok', true);
end;
$$;

-- Rotasi manual atau menindaklanjuti rotation_needed. p_reason: 'manual' atau 'leave'.
create function public.seru24_rotate_group_key(
  p_conversation_id uuid, p_new_epoch int, p_key_check text, p_envelopes jsonb, p_reason text default 'manual'
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_conversation uuid;
  v_code text;
begin
  select c.id into v_conversation from seru24.conversations c
   where c.id = p_conversation_id and c.kind = 'group' and c.deleted_at is null
   for update;

  v_code := case
    when not seru24.device_ok(v_user) then 'device_not_registered'
    when v_conversation is null or not seru24.is_group_admin(p_conversation_id, v_user) then 'forbidden'
    when p_reason not in ('manual', 'leave') then 'invalid_input'
    when not seru24.rate_limit_ok('group_rotate', 20, interval '1 hour') then 'rate_limited'
    else seru24.apply_group_rotation(p_conversation_id, v_user, p_new_epoch, p_key_check, p_envelopes, p_reason)
  end;

  if v_code is not null then
    perform seru24.write_log('warning', 'key', 'group_rotate_rejected', 'Rotasi kunci grup ditolak',
                             jsonb_build_object('code', v_code, 'conversation_id', p_conversation_id),
                             case v_code when 'rate_limited' then 429 when 'epoch_conflict' then 409 else 403 end);
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  perform seru24.write_log('notice', 'key', 'group_key_rotated', 'Kunci grup dirotasi',
                           jsonb_build_object('conversation_id', p_conversation_id, 'epoch', p_new_epoch));
  perform seru24.notify_group(p_conversation_id, 'group_update');
  return jsonb_build_object('ok', true);
end;
$$;

-- Anggota membungkus ulang envelope miliknya setelah merotasi kunci pribadi (tanpa admin).
-- p_items: [{key_epoch, wrapped_key, nonce, sender_key_version, recipient_key_version}]; wrapped_by = dirinya.
create function public.seru24_rewrap_own_group_keys(p_conversation_id uuid, p_items jsonb) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_updated int;
begin
  if seru24.group_role(p_conversation_id, v_user) is null then
    return jsonb_build_object('ok', false, 'code', 'not_member');
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 1024 then
    return jsonb_build_object('ok', false, 'code', 'invalid_input');
  end if;

  update seru24.group_key_envelopes e
     set wrapped_key = i.wrapped_key, nonce = i.nonce, wrapped_by = v_user,
         sender_key_version = i.sender_key_version, recipient_key_version = i.recipient_key_version
    from jsonb_to_recordset(p_items)
         as i(key_epoch int, wrapped_key text, nonce text, sender_key_version smallint, recipient_key_version smallint)
   where e.conversation_id = p_conversation_id and e.member_id = v_user and e.key_epoch = i.key_epoch
     and i.wrapped_key ~ '^[A-Za-z0-9+/]{64}$' and i.nonce ~ '^[A-Za-z0-9+/]{16}$'
     and seru24.key_valid(v_user, i.sender_key_version) and seru24.key_valid(v_user, i.recipient_key_version);
  get diagnostics v_updated = row_count;

  perform seru24.write_log('notice', 'key', 'group_keys_rewrapped', 'Envelope grup dibungkus ulang',
                           jsonb_build_object('conversation_id', p_conversation_id, 'count', v_updated));
  return jsonb_build_object('ok', true, 'updated', v_updated);
end;
$$;

-- Hanya owner. p_role = 'owner' memindahkan kepemilikan (pemilik lama menjadi admin).
create function public.seru24_set_group_member_role(p_conversation_id uuid, p_user uuid, p_role text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  if p_role not in ('owner', 'admin', 'member') then
    return jsonb_build_object('ok', false, 'code', 'invalid_input');
  end if;
  perform 1 from seru24.conversations c where c.id = p_conversation_id for update;
  if seru24.group_role(p_conversation_id, v_user) is distinct from 'owner' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_user = v_user or seru24.group_role(p_conversation_id, p_user) is null then
    return jsonb_build_object('ok', false, 'code', 'not_member');
  end if;

  if p_role = 'owner' then
    update seru24.conversation_members set role = 'admin'
     where conversation_id = p_conversation_id and user_id = v_user;
  end if;
  update seru24.conversation_members set role = p_role
   where conversation_id = p_conversation_id and user_id = p_user;

  perform seru24.write_log('notice', 'security', 'group_role_changed', 'Peran anggota grup diubah',
                           jsonb_build_object('conversation_id', p_conversation_id, 'target', p_user, 'role', p_role));
  perform seru24.notify_group(p_conversation_id, 'group_update');
  return jsonb_build_object('ok', true);
end;
$$;

-- Ganti nama grup. Ciphertext dibuat klien dengan msg_key epoch p_name_epoch (epoch yang ada).
create function public.seru24_update_group_info(
  p_conversation_id uuid, p_name_ciphertext text, p_name_nonce text, p_name_epoch int
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  if not seru24.is_group_admin(p_conversation_id, v_user) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_name_ciphertext is null or char_length(p_name_ciphertext) not between 1 and 512
     or p_name_nonce !~ '^[A-Za-z0-9+/]{16}$'
     or not exists (select 1 from seru24.group_key_epochs ep
                     where ep.conversation_id = p_conversation_id and ep.key_epoch = p_name_epoch) then
    return jsonb_build_object('ok', false, 'code', 'invalid_input');
  end if;

  update seru24.group_info
     set name_ciphertext = p_name_ciphertext, name_nonce = p_name_nonce, name_epoch = p_name_epoch
   where conversation_id = p_conversation_id;
  perform seru24.notify_group(p_conversation_id, 'group_update');
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Link undangan: klien membuat token acak 32 byte (base64url) dan hanya mengirim SHA-256 hex-nya.
-- ---------------------------------------------------------------------------

create function public.seru24_create_group_invite(
  p_conversation_id uuid, p_token_hash text, p_expires_in_seconds int, p_max_uses smallint default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_invite seru24.group_invites%rowtype;
begin
  if not seru24.is_group_admin(p_conversation_id, v_user) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_expires_in_seconds is null or p_expires_in_seconds not between 60 and 604800
     or p_max_uses not between 1 and 1000 then
    return jsonb_build_object('ok', false, 'code', 'invalid_input');
  end if;
  if not seru24.rate_limit_ok('group_invite', 20, interval '1 hour') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;

  insert into seru24.group_invites (conversation_id, token_hash, created_by, expires_at, max_uses)
  values (p_conversation_id, p_token_hash, v_user, now() + make_interval(secs => p_expires_in_seconds), p_max_uses)
  returning * into v_invite;
  return jsonb_build_object('ok', true, 'id', v_invite.id, 'expires_at', v_invite.expires_at);
end;
$$;

create function public.seru24_list_group_invites(p_conversation_id uuid)
returns table (
  id uuid, created_by uuid, expires_at timestamptz, max_uses smallint, use_count smallint,
  revoked_at timestamptz, created_at timestamptz
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  if not seru24.is_group_admin(p_conversation_id, v_user) then
    return;
  end if;
  return query
    select i.id, i.created_by, i.expires_at, i.max_uses, i.use_count, i.revoked_at, i.created_at
    from seru24.group_invites i
    where i.conversation_id = p_conversation_id
    order by i.created_at desc
    limit 100;
end;
$$;

create function public.seru24_revoke_group_invite(p_invite_id uuid) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  update seru24.group_invites i set revoked_at = now()
   where i.id = p_invite_id and i.revoked_at is null
     and seru24.is_group_admin(i.conversation_id, v_user);
  return found;
end;
$$;

-- Jawaban sengaja generik ('invalid_invite') agar token tidak bisa ditebak lewat perbedaan respons.
create function public.seru24_join_group_via_invite(p_token text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_invite seru24.group_invites%rowtype;
  v_status text;
begin
  if not seru24.device_ok(v_user) then
    return jsonb_build_object('ok', false, 'code', 'device_not_registered');
  end if;
  if not seru24.rate_limit_ok('group_join', 10, interval '1 hour') then
    perform seru24.write_log('warning', 'security', 'rate_limited', 'Join grup dibatasi', null, 429);
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_invite');
  end if;

  select i.* into v_invite from seru24.group_invites i
    join seru24.conversations c on c.id = i.conversation_id and c.deleted_at is null and c.kind = 'group'
   where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and i.revoked_at is null and i.expires_at > now()
     and (i.max_uses is null or i.use_count < i.max_uses);
  if v_invite.id is null then
    perform seru24.write_log('warning', 'security', 'invite_invalid', 'Token undangan grup tidak valid', null, 403);
    return jsonb_build_object('ok', false, 'code', 'invalid_invite');
  end if;

  if seru24.group_role(v_invite.conversation_id, v_user) is not null then
    return jsonb_build_object('ok', false, 'code', 'already_member');
  end if;
  if seru24.active_group_members(v_invite.conversation_id) >=
     (select g.max_members from seru24.group_info g where g.conversation_id = v_invite.conversation_id) then
    return jsonb_build_object('ok', false, 'code', 'group_full');
  end if;

  select r.status into v_status from seru24.group_join_requests r
   where r.conversation_id = v_invite.conversation_id and r.user_id = v_user;
  if v_status = 'rejected' then
    return jsonb_build_object('ok', false, 'code', 'rejected');
  end if;

  -- bekas anggota (status 'approved' lalu keluar) boleh mengajukan lagi
  insert into seru24.group_join_requests (conversation_id, user_id, invite_id)
  values (v_invite.conversation_id, v_user, v_invite.id)
  on conflict (conversation_id, user_id) do update
    set status = 'pending', invite_id = excluded.invite_id, decided_by = null
    where seru24.group_join_requests.status = 'approved';

  perform seru24.notify_group(v_invite.conversation_id, 'group_update');
  return jsonb_build_object('ok', true, 'code', 'pending', 'conversation_id', v_invite.conversation_id);
end;
$$;

create function public.seru24_list_group_join_requests(p_conversation_id uuid)
returns table (user_id uuid, username text, display_name text, created_at timestamptz)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  if not seru24.is_group_admin(p_conversation_id, v_user) then
    return;
  end if;
  return query
    select r.user_id, p.username::text, p.display_name::text, r.created_at
    from seru24.group_join_requests r
    join seru24.profiles p on p.id = r.user_id and p.banned_at is null and p.deleted_at is null
    where r.conversation_id = p_conversation_id and r.status = 'pending'
    order by r.created_at
    limit 200;
end;
$$;

create function public.seru24_reject_group_join(p_conversation_id uuid, p_user uuid) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
begin
  update seru24.group_join_requests r set status = 'rejected', decided_by = v_user
   where r.conversation_id = p_conversation_id and r.user_id = p_user and r.status = 'pending'
     and seru24.is_group_admin(p_conversation_id, v_user);
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- Pesan grup
-- ---------------------------------------------------------------------------

-- Hanya kind 'text' (lampiran grup tahap berikutnya). sender_key_version = versi kunci pribadi pengirim saat ini.
create function public.seru24_send_group_message(
  p_conversation_id uuid, p_client_msg_id uuid, p_ciphertext text, p_nonce text,
  p_sender_key_version smallint, p_key_epoch int,
  p_reply_to uuid default null, p_offline_sent_at timestamptz default null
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
     sender_key_version, recipient_key_version, key_epoch, reply_to, offline_sent_at, expires_at)
  values
    (p_conversation_id, v_user, v_conversation.last_seq, p_client_msg_id, 'text', p_ciphertext, p_nonce,
     p_sender_key_version, null, p_key_epoch, p_reply_to, v_offline,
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

-- Hanya pesan sejak epoch anggota bergabung (key_epoch >= joined_epoch).
create function public.seru24_get_group_messages(
  p_conversation_id uuid, p_after_seq bigint default null, p_before_seq bigint default null, p_limit int default 50
)
returns table (
  id uuid, conversation_id uuid, sender_id uuid, seq bigint, client_msg_id uuid, kind text,
  ciphertext text, nonce text, sender_key_version smallint, key_epoch int,
  reply_to uuid, created_at timestamptz, offline_sent_at timestamptz,
  edited_at timestamptz, deleted_at timestamptz, expires_at timestamptz
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user uuid := seru24.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_joined int;
begin
  if seru24.group_role(p_conversation_id, v_user) is null then
    return;
  end if;
  select cm.joined_epoch into v_joined from seru24.conversation_members cm
   where cm.conversation_id = p_conversation_id and cm.user_id = v_user;
  return query
    select m.id, m.conversation_id, m.sender_id, m.seq, m.client_msg_id, m.kind::text,
           m.ciphertext, m.nonce::text, m.sender_key_version, m.key_epoch,
           m.reply_to, m.created_at, m.offline_sent_at, m.edited_at, m.deleted_at, m.expires_at
    from seru24.messages m
    where m.conversation_id = p_conversation_id
      and m.key_epoch >= v_joined
      and (m.expires_at is null or m.expires_at > now())
      and (p_after_seq is null or m.seq > p_after_seq)
      and (p_before_seq is null or m.seq < p_before_seq)
    order by case when p_after_seq is not null then m.seq end asc,
             case when p_after_seq is null then m.seq end desc
    limit v_limit;
end;
$$;

-- ===========================================================================
-- Hak eksekusi: hanya fungsi grup yang baru. Fungsi seru24_* lain (mis. file_*, khusus server)
-- sengaja tidak disentuh.
-- ===========================================================================
do $$
declare
  v_fn record;
begin
  for v_fn in
    select p.oid::regprocedure as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'seru24\_%group%'
  loop
    execute format('revoke all on function %s from public, anon', v_fn.signature);
    execute format('grant execute on function %s to authenticated', v_fn.signature);
  end loop;
end;
$$;

-- dua fungsi direct yang dibuat ulang di bagian 4
revoke all on function public.seru24_list_conversations(int, int, uuid) from public, anon;
grant execute on function public.seru24_list_conversations(int, int, uuid) to authenticated;
revoke all on function public.seru24_get_messages(uuid, bigint, bigint, int) from public, anon;
grant execute on function public.seru24_get_messages(uuid, bigint, bigint, int) to authenticated;

revoke all on all functions in schema seru24 from public, anon, authenticated;

commit;
