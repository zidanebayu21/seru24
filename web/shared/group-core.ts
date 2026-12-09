// Orkestrasi grup chat E2EE bersama web dan mobile, di atas shared/group-crypto.ts dan RPC seru24_*group*.
// Rancangan: doc/group.md. Group key hanya hidup di memori perangkat dan selalu dicocokkan dengan key_check
// dari server sebelum dipakai (OWASP ASVS V6.4: kunci tidak pernah terekspos ke server).

import { x25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { MAX_TEXT_LENGTH, fromBase64, randomId, toBase64, toBase64Url, type SecretKeyring } from './crypto'
import type { Me, Rpc } from './account-core'
import { parseFileBody, type FileMessageBody } from './file-core'
import {
  decryptGroupMessage,
  decryptGroupName,
  encryptGroupMessage,
  encryptGroupName,
  generateGroupKey,
  groupKeyCheck,
  unwrapGroupKey,
  verifyGroupKeyCheck,
  wrapGroupKey,
  type GroupEnvelope,
} from './group-crypto'

export type GroupRole = 'owner' | 'admin' | 'member'

/** Satu baris seru24_list_groups. */
export interface GroupSummary {
  id: string
  role: GroupRole
  key_epoch: number
  joined_epoch: number
  rotation_needed: boolean
  name_ciphertext: string
  name_nonce: string
  name_epoch: number
  avatar_path: string | null
  member_count: number
  last_message_at: string | null
  unread: number
  muted: boolean
  archived: boolean
  pinned: boolean
}

export interface GroupMember {
  user_id: string
  username: string
  display_name: string
  role: GroupRole
  joined_at: string
}

/** Satu baris seru24_get_group_messages. */
export interface GroupMessage {
  id: string
  conversation_id: string
  sender_id: string | null
  seq: number
  client_msg_id: string
  kind: 'text' | 'file'
  ciphertext: string | null
  nonce: string | null
  sender_key_version: number
  key_epoch: number
  reply_to: string | null
  created_at: string
  offline_sent_at?: string | null
  edited_at: string | null
  deleted_at: string | null
  expires_at: string | null
}

export interface GroupResult {
  ok: boolean
  /** Kode penolakan server, mis. forbidden, epoch_conflict, stale_key, unavailable, rate_limited. */
  code?: string
}

interface PublicKeyRow {
  key_version: number
  public_key: string
  revoked: boolean
}

interface MemberKeyRow {
  user_id: string
  key_version: number
  public_key: string
}

interface EnvelopeRow {
  key_epoch: number
  key_check: string
  wrapped_key: string
  nonce: string
  wrapped_by: string | null
  sender_key_version: number
  recipient_key_version: number
}

/** Envelope untuk satu anggota, bentuk payload RPC (seru24.group_envelope). */
interface EnvelopePayload extends GroupEnvelope {
  member_id: string
  sender_key_version: number
  recipient_key_version: number
}

/**
 * Tempat group key yang sudah terverifikasi disimpan di perangkat ini (terenkripsi oleh pemanggil: secure storage di HP,
 * IndexedDB ber-wrap key di web), supaya pesan yang sudah pernah dimuat bisa dibaca lagi tanpa jaringan.
 * OWASP ASVS V6.4.1 (kunci disimpan terlindungi), V8.3.4.
 */
export interface GroupKeyCache {
  get: (conversationId: string, keyEpoch: number) => Promise<Uint8Array | null>
  set: (conversationId: string, keyEpoch: number, key: Uint8Array) => Promise<void>
}

/** Catatan kunci publik pertama yang dilihat per pengguna (TOFU); web: localStorage, mobile: secure storage. */
export interface GroupTofuStore {
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string) => Promise<void>
}

export interface GroupDeps {
  rpc: Rpc
  getKeyring: () => SecretKeyring | null
  getMe: () => Me | null
  keyCache?: GroupKeyCache
  /**
   * Trust on first use untuk kunci anggota, dengan catatan yang SAMA dengan chat 1-ke-1 (seru24:tofu:<saya>:<pengguna>).
   * Tanpa ini pemeriksaan dilewati. OWASP ASVS V6.2.1 / V9.2 (kunci pihak lawan tidak boleh diganti diam-diam oleh server).
   */
  tofu?: GroupTofuStore
}

export interface InviteTicket {
  id: string
  /** Token acak 32 byte (base64url). Taruh di fragment link (#token), jangan di query atau path. */
  token: string
  expires_at: string
}

const MAX_NAME_LENGTH = 100

const fail = (message: string) => new Error(message)

export const createGroups = (deps: GroupDeps) => {
  const publicKeys = new Map<string, PublicKeyRow[]>()
  /** conversationId -> (epoch -> group key) */
  const groupKeys = new Map<string, Map<number, Uint8Array>>()
  const previews = new Map<string, string>()

  const resetGroups = () => {
    publicKeys.clear()
    previews.clear()
    for (const epochs of groupKeys.values()) for (const key of epochs.values()) key.fill(0)
    groupKeys.clear()
  }

  const self = () => {
    const me = deps.getMe()
    const version = me?.key_version
    const secret = version ? deps.getKeyring()?.[String(version)] : undefined
    if (!me || !version || !secret) throw fail('Kunci belum siap')
    return { me, version, secret }
  }

  const fetchPublicKeys = async (userId: string, force = false) => {
    if (force || !publicKeys.has(userId)) {
      publicKeys.set(userId, await deps.rpc<PublicKeyRow[]>('seru24_get_public_keys', { p_user: userId }))
    }
    return publicKeys.get(userId)!
  }

  const latestKey = (rows: PublicKeyRow[]) => rows.filter((r) => !r.revoked).at(-1)

  const publicKeyOf = async (userId: string, version: number): Promise<Uint8Array> => {
    const { me, secret } = self()
    if (userId === me.id) {
      const own = deps.getKeyring()?.[String(version)] ?? secret
      return x25519.getPublicKey(own)
    }
    const row = (await fetchPublicKeys(userId)).find((r) => r.key_version === version)
      ?? (await fetchPublicKeys(userId, true)).find((r) => r.key_version === version)
    if (!row) throw fail('Kunci publik tidak ditemukan')
    return fromBase64(row.public_key)
  }

  const KEY_CHANGED = 'Kunci keamanan seorang anggota berubah. Periksa di info grup, lalu percayai kuncinya.'
  const tofuKey = (userId: string) => `seru24:tofu:${self().me.id}:${userId}`

  /** true = cocok dengan catatan pertama; pengguna yang baru pertama kali dilihat dicatat dan dianggap cocok. */
  const isKnownKey = async (userId: string, publicKey: string): Promise<boolean> => {
    if (!deps.tofu) return true
    const known = await deps.tofu.get(tofuKey(userId)).catch(() => null)
    if (!known) {
      await deps.tofu.set(tofuKey(userId), publicKey).catch(() => undefined)
      return true
    }
    return known === publicKey
  }

  /** Anggota lain yang kunci publiknya berbeda dari yang pertama kali dilihat (user_id). */
  const changedMemberKeys = async (conversationId: string): Promise<string[]> => {
    const { me } = self()
    const rows = await deps.rpc<MemberKeyRow[]>('seru24_get_group_member_keys', { p_conversation_id: conversationId })
    // satu pembacaan penyimpanan aman per anggota, bersamaan: grup besar tidak menunggu satu per satu saat dibuka
    const checks = await Promise.all(
      rows.map(async (row) => (row.user_id !== me.id && !(await isKnownKey(row.user_id, row.public_key)) ? row.user_id : null)),
    )
    return checks.filter((id): id is string => id !== null)
  }

  /** Percayai kunci terbaru anggota ini (setelah diverifikasi lewat jalur lain). */
  const trustMemberKey = async (userId: string): Promise<void> => {
    const latest = latestKey(await fetchPublicKeys(userId, true))
    if (latest) await deps.tofu?.set(tofuKey(userId), latest.public_key)
  }

  const wrapFor = (
    conversationId: string,
    keyEpoch: number,
    groupKey: Uint8Array,
    recipients: MemberKeyRow[],
  ): EnvelopePayload[] => {
    const { me, version, secret } = self()
    return recipients.map((r) => ({
      member_id: r.user_id,
      ...wrapGroupKey(secret, fromBase64(r.public_key), groupKey, {
        conversationId,
        keyEpoch,
        wrapper: { userId: me.id, keyVersion: version },
        recipient: { userId: r.user_id, keyVersion: r.key_version },
      }),
      sender_key_version: version,
      recipient_key_version: r.key_version,
    }))
  }

  /** Membuka semua envelope milik kita; envelope yang gagal dibuka atau tidak cocok key_check dilewati. */
  const loadKeys = async (conversationId: string, force = false): Promise<Map<number, Uint8Array>> => {
    const cached = groupKeys.get(conversationId)
    if (cached && !force) return cached

    const { me } = self()
    const ring = deps.getKeyring() ?? {}
    const rows = await deps.rpc<EnvelopeRow[]>('seru24_get_group_envelopes', { p_conversation_id: conversationId })
    const opened = new Map<number, Uint8Array>()
    for (const row of rows) {
      const mySecret = ring[String(row.recipient_key_version)]
      if (!mySecret || !row.wrapped_by) continue
      try {
        const wrapperPublic = await publicKeyOf(row.wrapped_by, row.sender_key_version)
        const key = unwrapGroupKey(mySecret, wrapperPublic, row, {
          conversationId,
          keyEpoch: row.key_epoch,
          wrapper: { userId: row.wrapped_by, keyVersion: row.sender_key_version },
          recipient: { userId: me.id, keyVersion: row.recipient_key_version },
        })
        if (verifyGroupKeyCheck(key, conversationId, row.key_epoch, row.key_check)) opened.set(row.key_epoch, key)
        else key.fill(0)
      } catch {
        // envelope rusak atau kunci pembungkus tidak ada di perangkat ini: epoch itu tidak bisa dibaca
      }
    }
    if (cached) for (const key of cached.values()) key.fill(0)
    groupKeys.set(conversationId, opened)
    for (const [epoch, key] of opened) void deps.keyCache?.set(conversationId, epoch, key).catch(() => undefined)
    return opened
  }

  /** Memori dulu, lalu penyimpanan perangkat (tanpa jaringan), baru amplop dari server. */
  const keyFor = async (conversationId: string, epoch: number): Promise<Uint8Array> => {
    const inMemory = groupKeys.get(conversationId)?.get(epoch)
    if (inMemory) return inMemory
    const stored = await deps.keyCache?.get(conversationId, epoch).catch(() => null)
    if (stored) {
      const epochs = groupKeys.get(conversationId) ?? new Map<number, Uint8Array>()
      epochs.set(epoch, stored)
      groupKeys.set(conversationId, epochs)
      return stored
    }
    const key = (await loadKeys(conversationId)).get(epoch) ?? (await loadKeys(conversationId, true)).get(epoch)
    if (!key) throw fail('Kunci grup untuk epoch ini tidak tersedia')
    return key
  }

  const rejected = (res: GroupResult | null): GroupResult => (res?.ok ? { ok: true } : { ok: false, code: res?.code })

  const call = async (fn: string, args: Record<string, unknown>): Promise<GroupResult> =>
    rejected(await deps.rpc<GroupResult>(fn, args))

  const summary = async (conversationId: string): Promise<GroupSummary> => {
    const rows = await deps.rpc<GroupSummary[]>('seru24_list_groups', { p_id: conversationId })
    const row = rows[0]
    if (!row) throw fail('Grup tidak ditemukan')
    return row
  }

  const listGroups = (limit?: number, offset?: number) =>
    deps.rpc<GroupSummary[]>('seru24_list_groups', { p_limit: limit ?? null, p_offset: offset ?? 0 })

  const getMembers = (conversationId: string) =>
    deps.rpc<GroupMember[]>('seru24_get_group_members', { p_conversation_id: conversationId })

  /** Nama grup yang sudah dibuka; null bila kunci epoch nama tidak tersedia. */
  const groupName = async (group: GroupSummary): Promise<string | null> => {
    try {
      const key = await keyFor(group.id, group.name_epoch)
      return decryptGroupName(key, group.id, group.name_epoch, { ciphertext: group.name_ciphertext, nonce: group.name_nonce })
    } catch {
      return null
    }
  }

  /** Buat grup: klien membuat conversation_id, group key epoch 1, dan envelope untuk semua anggota awal. */
  const createGroup = async (name: string, memberIds: string[]): Promise<GroupResult & { conversation_id?: string }> => {
    const clean = name.trim()
    if (!clean || clean.length > MAX_NAME_LENGTH) throw fail(`Nama grup 1-${MAX_NAME_LENGTH} karakter`)
    const { me, version } = self()
    const others = [...new Set(memberIds)].filter((id) => id !== me.id)
    if (others.length === 0) throw fail('Pilih minimal satu anggota')

    const recipients: MemberKeyRow[] = [
      { user_id: me.id, key_version: version, public_key: toBase64(await publicKeyOf(me.id, version)) },
    ]
    for (const id of others) {
      const key = latestKey(await fetchPublicKeys(id, true))
      if (!key) throw fail('Ada anggota yang belum menyiapkan kunci enkripsi')
      recipients.push({ user_id: id, key_version: key.key_version, public_key: key.public_key })
    }

    const conversationId = randomId()
    const groupKey = generateGroupKey()
    const sealedName = encryptGroupName(groupKey, conversationId, 1, clean)
    const res = await deps.rpc<GroupResult & { conversation_id?: string }>('seru24_create_group', {
      p_conversation_id: conversationId,
      p_name_ciphertext: sealedName.ciphertext,
      p_name_nonce: sealedName.nonce,
      p_key_check: groupKeyCheck(groupKey, conversationId, 1),
      p_envelopes: wrapFor(conversationId, 1, groupKey, recipients),
    })
    groupKey.fill(0)
    return res?.ok ? { ok: true, conversation_id: res.conversation_id ?? conversationId } : rejected(res)
  }

  /** Parameter siap kirim ke RPC seru24_send_group_message. */
  const sealMessage = async (conversationId: string, keyEpoch: number, kind: 'text' | 'file', body: { t: string } | { f: FileMessageBody }, clientMsgId: string) => {
    const { me, version } = self()
    const groupKey = await keyFor(conversationId, keyEpoch)
    const sealed = encryptGroupMessage(groupKey, body, { conversationId, senderId: me.id, clientMsgId, kind }, keyEpoch)
    return {
      p_conversation_id: conversationId,
      p_client_msg_id: clientMsgId,
      p_ciphertext: sealed.ciphertext,
      p_nonce: sealed.nonce,
      p_sender_key_version: version,
      p_key_epoch: keyEpoch,
    }
  }

  const encryptText = async (conversationId: string, keyEpoch: number, text: string, clientMsgId = randomId()) => {
    if (text.length > MAX_TEXT_LENGTH) throw fail(`Maksimal ${MAX_TEXT_LENGTH} karakter`)
    return sealMessage(conversationId, keyEpoch, 'text', { t: text }, clientMsgId)
  }

  /** Pesan berisi file yang sudah diunggah: kunci file ikut di dalam ciphertext grup, id lampiran dikirim terpisah. */
  const encryptFile = async (conversationId: string, keyEpoch: number, file: FileMessageBody, clientMsgId = randomId()) => ({
    ...(await sealMessage(conversationId, keyEpoch, 'file', { f: file }, clientMsgId)),
    p_kind: 'file',
    p_attachment_id: file.id,
  })

  /** Isi pesan yang sudah dibuka; null = dihapus, kedaluwarsa, atau gagal dibuka (kunci salah / data diubah). */
  const openBody = async (message: GroupMessage): Promise<{ t?: unknown; f?: unknown } | null> => {
    if (message.deleted_at || !message.ciphertext || !message.nonce) return null
    try {
      const groupKey = await keyFor(message.conversation_id, message.key_epoch)
      return decryptGroupMessage<{ t?: unknown; f?: unknown }>(
        groupKey,
        { ciphertext: message.ciphertext, nonce: message.nonce },
        { conversationId: message.conversation_id, senderId: message.sender_id ?? '', clientMsgId: message.client_msg_id, kind: message.kind },
        message.key_epoch,
      )
    } catch {
      return null
    }
  }

  /** Teks pesan grup; null = bukan pesan teks, dihapus, kedaluwarsa, atau gagal dibuka. */
  const decryptText = async (message: GroupMessage): Promise<string | null> => {
    const body = message.kind === 'text' ? await openBody(message) : null
    return typeof body?.t === 'string' ? body.t.slice(0, MAX_TEXT_LENGTH) : null
  }

  /** File pada pesan kind 'file'; null bila bukan file atau gagal dibuka. */
  const decryptFile = async (message: GroupMessage): Promise<FileMessageBody | null> =>
    message.kind === 'file' ? parseFileBody((await openBody(message))?.f) : null

  const fetchMessages = (conversationId: string, opts: { afterSeq?: number; beforeSeq?: number; limit?: number } = {}) =>
    deps.rpc<GroupMessage[]>('seru24_get_group_messages', {
      p_conversation_id: conversationId,
      p_after_seq: opts.afterSeq ?? null,
      p_before_seq: opts.beforeSeq ?? null,
      p_limit: opts.limit ?? 50,
    })

  /**
   * Cuplikan pesan terakhir untuk daftar chat ("Anda: ..." / "Nama: ..."); kosong bila belum ada pesan atau
   * tidak bisa dibuka (dihapus / kunci belum ada). Dibuka sekali per pesan terakhir (id + waktu).
   */
  const lastPreview = async (group: GroupSummary): Promise<string> => {
    if (!group.last_message_at) return ''
    const cacheKey = `${group.id}:${group.last_message_at}`
    const cached = previews.get(cacheKey)
    if (cached !== undefined) return cached
    try {
      const [latest] = await fetchMessages(group.id, { limit: 1 })
      const file = latest?.kind === 'file' ? await decryptFile(latest) : null
      const text = file ? `📎 ${file.name}` : latest ? await decryptText(latest) : null
      if (!latest || !text) return ''
      let who = ''
      if (latest.sender_id && latest.sender_id === deps.getMe()?.id) who = 'Anda: '
      else if (latest.sender_id) {
        const member = (await getMembers(group.id)).find((m) => m.user_id === latest.sender_id)
        who = member ? `${member.display_name || member.username}: ` : ''
      }
      const line = `${who}${text.replace(/\s+/g, ' ')}`
      previews.set(cacheKey, line)
      return line
    } catch {
      return ''
    }
  }

  /** Group key epoch aktif yang sudah terverifikasi key_check; admin yang mengundang wajib melewati ini. */
  const activeKey = async (group: GroupSummary) => keyFor(group.id, group.key_epoch)

  /** Undang langsung, atau setujui permintaan join yang pending. */
  const addMember = async (conversationId: string, userId: string): Promise<GroupResult> => {
    const group = await summary(conversationId)
    const groupKey = await activeKey(group)
    const target = latestKey(await fetchPublicKeys(userId, true))
    if (!target) throw fail('Pengguna belum menyiapkan kunci enkripsi')
    if (!(await isKnownKey(userId, target.public_key))) throw fail(KEY_CHANGED)
    const [envelope] = wrapFor(conversationId, group.key_epoch, groupKey, [
      { user_id: userId, key_version: target.key_version, public_key: target.public_key },
    ])
    return call('seru24_add_group_member', {
      p_conversation_id: conversationId,
      p_user: userId,
      p_key_epoch: group.key_epoch,
      p_wrapped_key: envelope!.wrapped_key,
      p_nonce: envelope!.nonce,
      p_sender_key_version: envelope!.sender_key_version,
      p_recipient_key_version: envelope!.recipient_key_version,
    })
  }

  /** Group key epoch baru + envelope untuk semua anggota aktif, kecuali `exclude`. */
  const buildRotation = async (conversationId: string, newEpoch: number, exclude?: string) => {
    const members = (await deps.rpc<MemberKeyRow[]>('seru24_get_group_member_keys', { p_conversation_id: conversationId }))
      .filter((m) => m.user_id !== exclude)
    // kunci baru tidak boleh dibungkus untuk kunci anggota yang berubah diam-diam (mis. ditukar server)
    for (const m of members) if (m.user_id !== self().me.id && !(await isKnownKey(m.user_id, m.public_key))) throw fail(KEY_CHANGED)
    const groupKey = generateGroupKey()
    const payload = {
      p_new_epoch: newEpoch,
      p_key_check: groupKeyCheck(groupKey, conversationId, newEpoch),
      p_envelopes: wrapFor(conversationId, newEpoch, groupKey, members),
    }
    groupKey.fill(0)
    return payload
  }

  /** Keluarkan anggota sekaligus merotasi group key untuk anggota yang tersisa (satu transaksi di server). */
  const removeMember = async (conversationId: string, userId: string): Promise<GroupResult> => {
    const group = await summary(conversationId)
    const res = await call('seru24_remove_group_member', {
      p_conversation_id: conversationId,
      p_user: userId,
      ...(await buildRotation(conversationId, group.key_epoch + 1, userId)),
    })
    if (res.ok) await loadKeys(conversationId, true)
    return res
  }

  /** Rotasi manual, atau menindaklanjuti rotation_needed setelah ada anggota yang keluar sendiri. */
  const rotateKey = async (conversationId: string): Promise<GroupResult> => {
    const group = await summary(conversationId)
    const res = await call('seru24_rotate_group_key', {
      p_conversation_id: conversationId,
      p_reason: group.rotation_needed ? 'leave' : 'manual',
      ...(await buildRotation(conversationId, group.key_epoch + 1)),
    })
    if (res.ok) await loadKeys(conversationId, true)
    return res
  }

  const leave = (conversationId: string) => call('seru24_leave_group', { p_conversation_id: conversationId })

  const setRole = (conversationId: string, userId: string, role: GroupRole) =>
    call('seru24_set_group_member_role', { p_conversation_id: conversationId, p_user: userId, p_role: role })

  const rename = async (conversationId: string, name: string): Promise<GroupResult> => {
    const clean = name.trim()
    if (!clean || clean.length > MAX_NAME_LENGTH) throw fail(`Nama grup 1-${MAX_NAME_LENGTH} karakter`)
    const group = await summary(conversationId)
    const sealed = encryptGroupName(await activeKey(group), conversationId, group.key_epoch, clean)
    return call('seru24_update_group_info', {
      p_conversation_id: conversationId,
      p_name_ciphertext: sealed.ciphertext,
      p_name_nonce: sealed.nonce,
      p_name_epoch: group.key_epoch,
    })
  }

  /** Link undangan: server hanya menerima SHA-256 token; token asli hanya ada di link. */
  const createInvite = async (
    conversationId: string,
    opts: { expiresInSeconds?: number; maxUses?: number | null } = {},
  ): Promise<GroupResult & { invite?: InviteTicket }> => {
    const token = toBase64Url(randomBytes(32))
    const res = await deps.rpc<GroupResult & { id?: string; expires_at?: string }>('seru24_create_group_invite', {
      p_conversation_id: conversationId,
      p_token_hash: bytesToHex(sha256(utf8ToBytes(token))),
      p_expires_in_seconds: opts.expiresInSeconds ?? 86400,
      p_max_uses: opts.maxUses ?? null,
    })
    return res?.ok && res.id && res.expires_at
      ? { ok: true, invite: { id: res.id, token, expires_at: res.expires_at } }
      : rejected(res)
  }

  const joinViaInvite = (token: string) => deps.rpc<GroupResult & { conversation_id?: string }>('seru24_join_group_via_invite', { p_token: token })

  const listInvites = (conversationId: string) =>
    deps.rpc<Array<{ id: string; created_by: string | null; expires_at: string; max_uses: number | null; use_count: number; revoked_at: string | null; created_at: string }>>(
      'seru24_list_group_invites', { p_conversation_id: conversationId })

  const revokeInvite = (inviteId: string) => deps.rpc<boolean>('seru24_revoke_group_invite', { p_invite_id: inviteId })

  const listJoinRequests = (conversationId: string) =>
    deps.rpc<Array<{ user_id: string; username: string; display_name: string; created_at: string }>>(
      'seru24_list_group_join_requests', { p_conversation_id: conversationId })

  const rejectJoin = (conversationId: string, userId: string) =>
    deps.rpc<boolean>('seru24_reject_group_join', { p_conversation_id: conversationId, p_user: userId })

  /** Setelah kunci pribadi dirotasi: bungkus ulang envelope lama untuk diri sendiri dengan versi kunci terbaru. */
  const rewrapOwnKeys = async (conversationId: string): Promise<GroupResult> => {
    const { me, version, secret } = self()
    const keys = await loadKeys(conversationId, true)
    const rows = await deps.rpc<EnvelopeRow[]>('seru24_get_group_envelopes', { p_conversation_id: conversationId })
    const items = rows
      .filter((r) => r.recipient_key_version !== version && keys.has(r.key_epoch))
      .map((r) => ({
        key_epoch: r.key_epoch,
        ...wrapGroupKey(secret, x25519.getPublicKey(secret), keys.get(r.key_epoch)!, {
          conversationId,
          keyEpoch: r.key_epoch,
          wrapper: { userId: me.id, keyVersion: version },
          recipient: { userId: me.id, keyVersion: version },
        }),
        sender_key_version: version,
        recipient_key_version: version,
      }))
    if (items.length === 0) return { ok: true }
    return call('seru24_rewrap_own_group_keys', { p_conversation_id: conversationId, p_items: items })
  }

  return {
    resetGroups,
    getGroup: summary,
    listGroups,
    getMembers,
    lastPreview,
    changedMemberKeys,
    trustMemberKey,
    groupName,
    createGroup,
    encryptText,
    encryptFile,
    decryptText,
    decryptFile,
    fetchMessages,
    addMember,
    removeMember,
    rotateKey,
    leave,
    setRole,
    rename,
    createInvite,
    joinViaInvite,
    listInvites,
    revokeInvite,
    listJoinRequests,
    rejectJoin,
    rewrapOwnKeys,
  }
}
