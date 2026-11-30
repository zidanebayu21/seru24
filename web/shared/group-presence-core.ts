// Status online dan "sedang mengetik…" anggota grup, bersama web dan mobile.
// Channel Realtime privat "conv:<id>" yang sama dengan chat 1-ke-1 (policy realtime.messages memakai is_member, jadi
// berlaku untuk anggota grup); tanpa tabel dan tanpa isi pesan. "Online" = anggota sedang membuka grup ini.
// OWASP ASVS V4.1.3: hanya anggota yang bisa bergabung dan mengirim sinyal.

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { TYPING_SEND_INTERVAL_MS, TYPING_VISIBLE_MS } from './presence-core'

export interface GroupPresence {
  /** user_id anggota lain yang sedang membuka grup. */
  onlineIds: string[]
  /** user_id anggota lain yang sedang mengetik. */
  typingIds: string[]
}

export const EMPTY_GROUP_PRESENCE: GroupPresence = { onlineIds: [], typingIds: [] }

/** Teks subjudul: siapa yang mengetik, atau berapa yang online; kosong bila tidak ada. */
export const groupPresenceLabel = (state: GroupPresence, nameOf: (userId: string) => string): string => {
  const names = state.typingIds.map(nameOf)
  if (names.length === 1) return `${names[0]} mengetik…`
  if (names.length === 2) return `${names[0]} dan ${names[1]} mengetik…`
  if (names.length > 2) return `${names.length} orang mengetik…`
  return state.onlineIds.length > 0 ? `${state.onlineIds.length} online` : ''
}

export const createGroupPresence = (
  client: SupabaseClient,
  conversationId: string,
  myId: string,
  onChange: (state: GroupPresence) => void,
) => {
  let onlineIds: string[] = []
  const typing = new Map<string, ReturnType<typeof setTimeout>>()
  let lastSent = 0

  const emit = () => onChange({ onlineIds, typingIds: [...typing.keys()] })
  const stopTyping = (userId: string) => {
    clearTimeout(typing.get(userId))
    if (typing.delete(userId)) emit()
  }

  const channel: RealtimeChannel = client.channel(`conv:${conversationId}`, {
    config: { private: true, presence: { key: myId } },
  })
  channel.on('presence', { event: 'sync' }, () => {
    onlineIds = Object.keys(channel.presenceState()).filter((key) => key !== myId)
    emit()
  })
  channel.on('broadcast', { event: 'typing' }, ({ payload }) => {
    const userId = (payload as { user_id?: unknown } | undefined)?.user_id
    if (typeof userId !== 'string' || userId === myId) return
    clearTimeout(typing.get(userId))
    typing.set(userId, setTimeout(() => stopTyping(userId), TYPING_VISIBLE_MS))
    emit()
  })
  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') channel.track({ at: Date.now() }).catch(() => undefined)
  })

  /** Panggil saat pengguna mengetik; pengiriman dibatasi TYPING_SEND_INTERVAL_MS. */
  const notifyTyping = () => {
    const now = Date.now()
    if (now - lastSent < TYPING_SEND_INTERVAL_MS) return
    lastSent = now
    channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: myId } }).catch(() => undefined)
  }

  const close = () => {
    for (const timer of typing.values()) clearTimeout(timer)
    typing.clear()
    client.removeChannel(channel).catch(() => undefined)
  }

  return { notifyTyping, clearTyping: stopTyping, close }
}
