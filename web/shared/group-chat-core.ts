// Pengendali percakapan grup yang dipakai bersama web dan mobile: cache lokal, muat pesan lama, sinkron, kirim,
// balas, hapus, pin, dan pencarian. Layar (Vue / React Native) hanya menampilkan snapshot dan memanggil fungsi di sini.
// Pesan di server dan cache lokal tetap berupa ciphertext; teks hanya didekripsi di memori klien
// (OWASP ASVS V8.3, V6.4). Pola mengikuti halaman chat 1-ke-1 (pages/chats/[id].vue).

import {
  CHAT_PAGE_SIZE,
  SEND_ERRORS,
  changedMessages,
  compareBubbles,
  markMessageDeleted,
  mergeCachedMessages,
  messageTime,
  mergePagedBubbles,
  oldestPersistedSeq,
  replySnippet,
  sliceMessagesPage,
} from './chat-core'
import { randomId } from './crypto'
import { isVoiceFile, safeFileName, type FileMessageBody } from './file-core'
import { scheduledAsGroupMessage, scheduleUploadedFile, toGroupScheduleParams, type GroupScheduledRow, type ScheduleResult } from './schedule-core'
import type { GroupMessage, GroupResult } from './group-core'
import { MAX_PINS, addPin, canPin, parsePins, pinsNewestFirst, pinsStorageKey, prunePins, removePin } from './pin-core'

export interface GroupLine {
  /** client_msg_id; dipakai juga sebagai penanda pin. */
  key: string
  id: string | null
  seq: number
  senderId: string | null
  mine: boolean
  sender: string
  text: string | null
  createdAt: string
  /** Dikirim saat offline (waktu kirim direvisi). */
  revised: boolean
  deleted: boolean
  pending: boolean
  failed: string
  replyTo: string | null
  /** Lampiran (pesan kind 'file'); text berisi label "📎 nama" supaya balasan dan pencarian tetap bekerja. */
  file: FileMessageBody | null
  /** Status unggah yang sedang berjalan (mis. "Mengunggah 34%"); kosong bila tidak ada. */
  progress: string
}

/** Pesan terjadwal milik saya di grup ini; text null = tidak bisa dibuka (mis. kunci epoch lama sudah tidak ada). */
export interface GroupScheduledLine {
  row: GroupScheduledRow
  text: string | null
}

export interface GroupChatSnapshot {
  lines: GroupLine[]
  pins: GroupLine[]
  pinKeys: string[]
  pinFull: boolean
  hasOlder: boolean
  loadingOlder: boolean
  /** true setelah cache dan server selesai dimuat. */
  ready: boolean
  scheduled: GroupScheduledLine[]
  /** Pesan dengan seq sampai nilai ini sudah dibaca SEMUA anggota yang mengizinkan tanda baca (0 = belum ada). */
  readSeq: number
}

/** Penyimpanan lokal terenkripsi per percakapan (web: IndexedDB, mobile: SQLite). */
export interface GroupChatStore {
  load: () => Promise<{ messages: GroupMessage[]; deletedIds: Set<string>; clearedUpToSeq: number }>
  save: (messages: GroupMessage[]) => Promise<void>
  clear: (upToSeq: number) => Promise<void>
}

/** Parameter RPC seru24_send_group_message hasil enkripsi. */
interface GroupSendParams extends Record<string, unknown> {
  p_conversation_id: string
  p_client_msg_id: string
  p_ciphertext: string
  p_nonce: string
  p_sender_key_version: number
  p_key_epoch: number
}

/** Pesan teks grup yang diantrekan saat offline (hanya ciphertext; dikirim ulang dengan client_msg_id yang sama). */
export interface GroupQueuedItem {
  params: GroupSendParams & { p_reply_to?: string | null }
  queuedAt: string
}

/** Antrean kirim saat offline (mobile). Tanpa ini (web), pesan yang gagal karena jaringan langsung ditandai gagal. */
export interface GroupOfflineQueue {
  isOnline: () => boolean
  isNetworkError: (error: unknown) => boolean
  add: (item: GroupQueuedItem) => Promise<void>
  /** Antrean grup ini yang belum terkirim. */
  pending: () => Promise<GroupQueuedItem[]>
  /** Dipanggil saat pesan antrean terkirim atau ditolak server; mengembalikan fungsi berhenti. */
  onSent: (listener: (item: GroupQueuedItem, result: GroupResult & { id?: string; seq?: number; created_at?: string }) => void) => () => void
}

export const GROUP_QUEUED_NOTE = 'Menunggu sinyal, terkirim otomatis saat online'

export interface GroupChatDeps {
  conversationId: string
  myId: () => string | undefined
  groups: {
    encryptText: (conversationId: string, keyEpoch: number, text: string, clientMsgId?: string) => Promise<GroupSendParams>
    encryptFile: (conversationId: string, keyEpoch: number, file: FileMessageBody, clientMsgId?: string) => Promise<GroupSendParams & { p_kind: string; p_attachment_id: string }>
    decryptText: (message: GroupMessage) => Promise<string | null>
    decryptFile: (message: GroupMessage) => Promise<FileMessageBody | null>
    fetchMessages: (conversationId: string, opts?: { afterSeq?: number; beforeSeq?: number; limit?: number }) => Promise<GroupMessage[]>
  }
  rpc: <T>(fn: string, args?: Record<string, unknown>) => Promise<T>
  store: GroupChatStore
  /** Penyimpanan kecil untuk penanda pin (web: localStorage, mobile: secure storage). */
  kv: { get: (key: string) => Promise<string | null>; set: (key: string, value: string) => Promise<void> }
  /** Epoch group key aktif menurut layar, dan cara memperbaruinya dari server (saat server menolak dengan stale_epoch). */
  epoch: () => number
  refreshEpoch: () => Promise<number>
  /** Beri tahu server agar mengirim push ke anggota (best-effort). */
  notifySent?: (conversationId: string, messageId: string) => void
  /** Hapus file di server dan Drive (hanya pengunggah); dipanggil saat pesan file dihapus atau gagal terkirim. */
  deleteRemoteFile?: (id: string) => Promise<void>
  /** Awalan kunci penyimpanan pin; web memakai "seru24:" agar seragam dengan chat 1-ke-1. */
  pinKeyPrefix?: string
  offline?: GroupOfflineQueue
}

interface SendResult extends GroupResult {
  id?: string
  seq?: number
  created_at?: string
  offline_sent_at?: string | null
}

export const GROUP_SEND_ERRORS: Record<string, string> = {
  ...SEND_ERRORS,
  not_member: 'Anda bukan anggota grup ini.',
  stale_epoch: 'Kunci grup baru saja berubah. Coba kirim lagi.',
  invalid_reply: 'Pesan yang dibalas tidak ditemukan.',
  invalid_input: 'Pesan tidak valid.',
}

const MAX_JUMP_MESSAGES = 1000
const SEARCH_BATCH = 200

export const createGroupChat = (deps: GroupChatDeps) => {
  const { conversationId } = deps
  let all: GroupMessage[] = []
  let deletedIds = new Set<string>()
  let clearedUpToSeq = 0
  let lines: GroupLine[] = []
  let pinLines: GroupLine[] = []
  let pins: string[] = []
  let hasOlder = false
  let loadingOlder = false
  let serverExhausted = false
  let ready = false
  let readSeq = 0
  let scheduled: GroupScheduledLine[] = []
  let pinsReady = false
  let labels = new Map<string, string>()
  const listeners = new Set<(snapshot: GroupChatSnapshot) => void>()

  const snapshot = (): GroupChatSnapshot => ({
    lines: [...lines],
    pins: [...pinLines],
    pinKeys: [...pins],
    pinFull: !canPin(pins),
    hasOlder,
    loadingOlder,
    ready,
    scheduled: [...scheduled],
    readSeq,
  })
  const emit = () => {
    const current = snapshot()
    for (const listener of listeners) listener(current)
  }
  const subscribe = (listener: (snapshot: GroupChatSnapshot) => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  const pinStorageKey = () => `${deps.pinKeyPrefix ?? ''}${pinsStorageKey(deps.myId() ?? '', conversationId)}`
  const live = (m: GroupMessage) => !deletedIds.has(m.client_msg_id) && m.seq > clearedUpToSeq

  const fileLabel = (file: FileMessageBody) => (isVoiceFile(file) ? '🎤 Pesan suara' : `📎 ${file.name}`)

  /** Isi yang ditampilkan: label "📎 nama" / "🎤 Pesan suara" untuk file, selain itu teks. */
  const openContent = async (m: GroupMessage) => {
    const file = await deps.groups.decryptFile(m)
    return { file, text: file ? fileLabel(file) : await deps.groups.decryptText(m) }
  }

  const toLine = async (m: GroupMessage): Promise<GroupLine> => {
    const { file, text } = await openContent(m)
    return {
      key: m.client_msg_id,
      id: m.id,
      seq: m.seq,
      senderId: m.sender_id,
      mine: m.sender_id === deps.myId(),
      sender: (m.sender_id && labels.get(m.sender_id)) || 'Mantan anggota',
      text,
      createdAt: messageTime(m),
      revised: Boolean(m.offline_sent_at),
      deleted: Boolean(m.deleted_at),
      pending: false,
      failed: '',
      replyTo: m.reply_to,
      file,
      progress: '',
    }
  }

  /** Nama pengirim pada gelembung; dipanggil ulang saat daftar anggota berubah. */
  const setMembers = async (members: Array<{ user_id: string; username: string; display_name: string }>) => {
    labels = new Map(members.map((m) => [m.user_id, m.display_name || `@${m.username}`]))
    lines = await Promise.all(
      lines.map(async (l) => (l.senderId ? { ...l, sender: labels.get(l.senderId) ?? l.sender } : l)),
    )
    await rebuildPins()
    emit()
  }

  const savePins = async () => {
    await deps.kv.set(pinStorageKey(), JSON.stringify(pins)).catch(() => undefined)
  }

  const rebuildPins = async () => {
    const byKey = new Map(all.map((m) => [m.client_msg_id, m]))
    const rows = pinsNewestFirst(pins).flatMap((key) => byKey.get(key) ?? [])
    pinLines = await Promise.all(rows.map(toLine))
  }

  /** Pin yang pesannya sudah tidak ada dibuang, tapi hanya setelah cache dan server selesai dimuat. */
  const prune = async () => {
    if (!pinsReady) return
    const liveKeys = new Set(all.filter((m) => !m.deleted_at && live(m)).map((m) => m.client_msg_id))
    const kept = prunePins(pins, liveKeys)
    if (kept.length !== pins.length) {
      pins = kept
      await savePins()
    }
  }

  const togglePin = async (key: string) => {
    pins = pins.includes(key) ? removePin(pins, key) : addPin(pins, key)
    await savePins()
    await rebuildPins()
    emit()
  }

  const fetchPage = (beforeSeq?: number) => deps.groups.fetchMessages(conversationId, { beforeSeq, limit: CHAT_PAGE_SIZE })

  const persist = async (rows: GroupMessage[]) => {
    if (rows.length > 0) await deps.store.save(rows).catch(() => undefined)
  }

  const markRead = () => {
    const seq = lines.reduce((max, l) => (l.pending ? max : Math.max(max, l.seq)), 0)
    if (seq > 0) deps.rpc('seru24_mark_read', { p_conversation_id: conversationId, p_seq: seq }).catch(() => undefined)
  }

  const queuedAsMessage = (item: GroupQueuedItem): GroupMessage => ({
    id: item.params.p_client_msg_id,
    conversation_id: conversationId,
    sender_id: deps.myId() ?? null,
    seq: 0,
    client_msg_id: item.params.p_client_msg_id,
    kind: 'text',
    ciphertext: item.params.p_ciphertext,
    nonce: item.params.p_nonce,
    sender_key_version: item.params.p_sender_key_version,
    key_epoch: item.params.p_key_epoch,
    reply_to: item.params.p_reply_to ?? null,
    created_at: item.queuedAt,
    edited_at: null,
    deleted_at: null,
    expires_at: null,
  })

  let stopQueue: (() => void) | null = null

  /** Antrean offline terkirim (atau ditolak): gelembungnya diperbarui. Ditolak karena kunci berganti: dienkripsi ulang dan dikirim lagi. */
  const onQueuedSent: Parameters<GroupOfflineQueue['onSent']>[0] = async (item, result) => {
    if (item.params.p_conversation_id !== conversationId) return
    const key = item.params.p_client_msg_id
    let line = lines.find((l) => l.key === key)
    if (!line) {
      if (result.ok) return // salinan dari server tiba lewat realtime / sinkron
      line = { ...(await toLine(queuedAsMessage(item))), pending: true }
      lines.push(line)
    }
    if (result.ok) {
      await markSent(line, item.params, 'text', result)
    } else if ((result.code === 'stale_epoch' || result.code === 'stale_key') && line.text) {
      try {
        await deps.refreshEpoch()
        await deliver(line, line.text, true)
      } catch (error) {
        line.pending = false
        line.progress = ''
        line.failed = error instanceof Error && error.message ? error.message : 'Pesan gagal dikirim'
      }
    } else {
      line.pending = false
      line.progress = ''
      line.failed = GROUP_SEND_ERRORS[result.code ?? ''] ?? 'Pesan gagal dikirim'
    }
    lines = [...lines].sort(compareBubbles)
    emit()
  }

  /** Pesan antrean offline yang belum terkirim tampil lagi sebagai gelembung "menunggu sinyal" (mis. grup dibuka ulang). */
  const restoreQueued = async () => {
    if (!deps.offline) return
    stopQueue ??= deps.offline.onSent(onQueuedSent)
    const items = await deps.offline.pending().catch(() => [] as GroupQueuedItem[])
    let added = false
    for (const item of items) {
      const key = item.params.p_client_msg_id
      if (all.some((m) => m.client_msg_id === key) || lines.some((l) => l.key === key)) continue
      lines.push({ ...(await toLine(queuedAsMessage(item))), pending: true, progress: GROUP_QUEUED_NOTE })
      added = true
    }
    if (added) {
      lines.sort(compareBubbles)
      emit()
    }
  }

  /** Lepas langganan antrean offline saat layar ditutup. */
  const dispose = () => {
    stopQueue?.()
    stopQueue = null
  }

  /** Muat cache lokal lebih dulu (tampil seketika), lalu halaman terbaru dari server. */
  const init = async () => {
    const firstPage = fetchPage().then((rows) => ({ rows }), (cause: unknown) => ({ cause }))
    const [stored, savedPins] = await Promise.all([
      deps.store.load().catch(() => ({ messages: [] as GroupMessage[], deletedIds: new Set<string>(), clearedUpToSeq: 0 })),
      deps.kv.get(pinStorageKey()).catch(() => null),
    ])
    deletedIds = stored.deletedIds
    clearedUpToSeq = stored.clearedUpToSeq
    all = stored.messages
    pins = parsePins(savedPins)

    if (all.length > 0) {
      const slice = sliceMessagesPage(all, null, CHAT_PAGE_SIZE)
      lines = await Promise.all(slice.rows.map(toLine))
      hasOlder = slice.hasOlder
      emit()
    }

    try {
      const first = await firstPage
      if ('cause' in first) throw first.cause
      serverExhausted = first.rows.length < CHAT_PAGE_SIZE
      all = mergeCachedMessages(all, first.rows, deletedIds, clearedUpToSeq)
      await persist(first.rows)
      const latest = sliceMessagesPage(all, null, CHAT_PAGE_SIZE)
      hasOlder = latest.hasOlder || !serverExhausted
      lines = await Promise.all(latest.rows.map(toLine))
      markRead()
      void refreshReads()
    } catch (error) {
      if (all.length === 0) throw error instanceof Error ? error : new Error('Gagal memuat pesan')
    } finally {
      pinsReady = true
      await prune()
      await rebuildPins()
      ready = true
      emit()
      void restoreQueued().catch(() => undefined)
      void refreshScheduled()
    }
  }

  const loadOlder = async () => {
    if (!hasOlder || loadingOlder) return
    const beforeSeq = oldestPersistedSeq(lines)
    if (beforeSeq === null) {
      hasOlder = false
      emit()
      return
    }
    loadingOlder = true
    emit()
    try {
      if (!serverExhausted) {
        const rows = await fetchPage(beforeSeq).catch(() => null)
        if (rows) {
          if (rows.length < CHAT_PAGE_SIZE) serverExhausted = true
          all = mergeCachedMessages(all, rows, deletedIds, clearedUpToSeq)
          await persist(rows)
        }
      }
      const page = sliceMessagesPage(all, beforeSeq, CHAT_PAGE_SIZE)
      const older = await Promise.all(page.rows.map(toLine))
      hasOlder = page.hasOlder || !serverExhausted
      lines = mergePagedBubbles(older, lines)
    } finally {
      loadingOlder = false
      emit()
    }
  }

  const upsert = async (message: GroupMessage) => {
    if (!live(message)) return
    all = mergeCachedMessages(all, [message], deletedIds, clearedUpToSeq)
    await persist([message])
    const line = await toLine(message)
    const index = lines.findIndex((l) => l.key === line.key)
    if (index >= 0) lines[index] = line
    else lines.push(line)
    lines.sort(compareBubbles)
    await rebuildPins()
    emit()
  }

  /**
   * Status baca anggota lain. Centang dua baru muncul bila semua anggota yang mengizinkan tanda baca sudah membaca
   * (nilai terkecil mereka), seperti chat grup pada umumnya. Gagal/offline: nilai lama dipertahankan.
   */
  const refreshReads = async () => {
    const rows = await deps.rpc<Array<{ user_id: string; last_read_seq: number }> | null>(
      'seru24_group_read_seqs',
      { p_conversation_id: conversationId },
    ).catch(() => null)
    if (!rows) return
    const next = rows.length === 0 ? 0 : Math.min(...rows.map((r) => Number(r.last_read_seq) || 0))
    readSeq = Math.max(readSeq, next)
    emit()
  }

  /** Siaran realtime (message_new / message_update / read) dari channel pengguna. */
  const onRealtime = async (event: string, payload: Record<string, unknown>) => {
    if (payload.conversation_id !== conversationId) return
    if (event === 'read') {
      await refreshReads()
      return
    }
    if (event !== 'message_new' && event !== 'message_update') return
    await upsert(payload as unknown as GroupMessage)
    if (event === 'message_new' && payload.sender_id !== deps.myId()) markRead()
    // pesan saya sendiri masuk: bisa jadi jadwal yang baru terkirim
    if (event === 'message_new' && payload.sender_id === deps.myId() && scheduled.length > 0) await refreshScheduled()
  }

  /** Muat ulang daftar pesan terjadwal saya; gagal = daftar kosong (tidak mengganggu chat). */
  const refreshScheduled = async () => {
    try {
      const rows = await deps.rpc<GroupScheduledRow[]>('seru24_list_group_scheduled', { p_conversation_id: conversationId })
      const myId = deps.myId() ?? ''
      scheduled = await Promise.all(
        (rows ?? []).map(async (row) => ({ row, text: (await openContent(scheduledAsGroupMessage(row, conversationId, myId))).text })),
      )
    } catch {
      scheduled = []
    }
    emit()
  }

  /** Enkripsi dengan group key epoch aktif lalu jadwalkan; epoch yang basi diperbarui lalu dicoba sekali lagi. */
  const scheduleSealed = async (seal: () => Promise<Parameters<typeof toGroupScheduleParams>[0]>, at: Date, replyTo: string | null) => {
    const attempt = async () => deps.rpc<ScheduleResult>('seru24_schedule_group_message', toGroupScheduleParams(await seal(), at, replyTo))
    let result = await attempt()
    if (!result.ok && (result.code === 'stale_epoch' || result.code === 'stale_key')) {
      await deps.refreshEpoch()
      result = await attempt()
    }
    if (result.ok) await refreshScheduled()
    return result
  }

  /** Jadwalkan teks. */
  const schedule = async (text: string, at: Date, replyTo: string | null = null): Promise<ScheduleResult> => {
    const clean = text.trim()
    if (!clean) return { ok: false, code: 'invalid_input' }
    return scheduleSealed(() => deps.groups.encryptText(conversationId, deps.epoch(), clean), at, replyTo)
  }

  /**
   * Jadwalkan dokumen / pesan suara: upload mengenkripsi dan mengunggah file sekarang, pesan berisi kuncinya dilepas
   * server pada waktunya. File dihapus dari server bila penjadwalan gagal.
   */
  const scheduleFile = (upload: () => Promise<FileMessageBody>, at: Date, replyTo: string | null = null): Promise<ScheduleResult> =>
    scheduleUploadedFile(
      upload,
      (file) => scheduleSealed(() => deps.groups.encryptFile(conversationId, deps.epoch(), file), at, replyTo),
      (id) => deps.deleteRemoteFile?.(id) ?? Promise.resolve(),
    )

  /** Batalkan (atau buang dari daftar bila sudah gagal) satu jadwal. */
  const cancelScheduled = async (id: string): Promise<boolean> => {
    const ok = await deps.rpc<boolean>('seru24_cancel_scheduled', { p_id: id }).catch(() => false)
    if (ok) await refreshScheduled()
    return ok
  }

  /** Susul pesan baru/diedit/dihapus yang terlewat (tab tertidur, koneksi putus). */
  const resync = async () => {
    const rows = await fetchPage()
    const changed = changedMessages(all, rows)
    for (const row of changed) await upsert(row)
    if (changed.some((row) => row.sender_id !== deps.myId())) markRead()
    await refreshReads()
  }

  const pendingLine = (text: string, replyTo: string | null): GroupLine => ({
    key: `local-${randomId()}`,
    id: null,
    seq: 0,
    senderId: deps.myId() ?? null,
    mine: true,
    sender: 'Anda',
    text,
    createdAt: new Date().toISOString(),
    revised: false,
    deleted: false,
    pending: true,
    failed: '',
    replyTo,
    file: null,
    progress: '',
  })

  /** Pesan diterima server (langsung, atau dari antrean offline): gelembung final dan salinan terenkripsi ke cache. */
  const markSent = async (line: GroupLine, params: GroupQueuedItem['params'], kind: 'text' | 'file', result: SendResult) => {
    line.id = result.id ?? null
    line.seq = result.seq ?? line.seq
    line.createdAt = result.offline_sent_at ?? result.created_at ?? line.createdAt
    line.revised = Boolean(result.offline_sent_at)
    line.pending = false
    line.progress = ''
    const cached: GroupMessage = {
      id: result.id ?? params.p_client_msg_id,
      conversation_id: conversationId,
      sender_id: deps.myId() ?? null,
      seq: line.seq,
      client_msg_id: params.p_client_msg_id,
      kind,
      ciphertext: params.p_ciphertext,
      nonce: params.p_nonce,
      sender_key_version: params.p_sender_key_version,
      key_epoch: params.p_key_epoch,
      reply_to: line.replyTo,
      created_at: line.createdAt,
      edited_at: null,
      deleted_at: null,
      expires_at: null,
    }
    all = mergeCachedMessages(all, [cached], deletedIds, clearedUpToSeq)
    await persist([cached])
    if (result.id && result.code !== 'duplicate') deps.notifySent?.(conversationId, result.id)
  }

  /** content: teks, atau file yang sudah diunggah. */
  const deliver = async (line: GroupLine, content: string | FileMessageBody, retry: boolean): Promise<void> => {
    const sealed = typeof content === 'string'
      ? await deps.groups.encryptText(conversationId, deps.epoch(), content)
      : await deps.groups.encryptFile(conversationId, deps.epoch(), content)
    const params = { ...sealed, p_reply_to: line.replyTo }
    line.key = params.p_client_msg_id
    let result: SendResult
    try {
      if (deps.offline && !deps.offline.isOnline()) throw new TypeError('offline')
      result = await deps.rpc<SendResult>('seru24_send_group_message', params)
    } catch (error) {
      // sinyal hilang: teks (sudah terenkripsi) masuk antrean dan dikirim otomatis saat online; file tidak diantrekan
      // karena unggahannya sendiri butuh jaringan
      if (typeof content === 'string' && deps.offline && (deps.offline.isNetworkError(error) || !deps.offline.isOnline())) {
        await deps.offline.add({ params, queuedAt: new Date().toISOString() })
        line.progress = GROUP_QUEUED_NOTE
        return
      }
      throw error
    }
    if (result.ok) {
      await markSent(line, params, typeof content === 'string' ? 'text' : 'file', result)
      return
    }
    if ((result.code === 'stale_epoch' || result.code === 'stale_key') && !retry) {
      await deps.refreshEpoch()
      return deliver(line, content, true)
    }
    line.pending = false
    line.failed = GROUP_SEND_ERRORS[result.code ?? ''] ?? 'Pesan gagal dikirim'
  }

  /** Kirim teks. Gelembung "mengirim…" tampil seketika; gagal ditandai di gelembungnya, tidak melempar error. */
  const send = async (text: string, replyTo: string | null = null) => {
    const clean = text.trim()
    if (!clean) return
    const line = pendingLine(clean, replyTo)
    lines.push(line)
    emit()
    try {
      await deliver(line, clean, false)
    } catch (error) {
      line.pending = false
      line.failed = error instanceof Error && error.message ? error.message : 'Pesan gagal dikirim'
    }
    lines = [...lines]
    emit()
  }

  /**
   * Kirim satu file: gelembung "mengirim…" tampil seketika, upload melaporkan progres lewat onProgress, lalu pesan
   * berisi kunci file (terenkripsi grup) dikirim. File yang sudah terunggah tapi pesannya gagal dihapus dari server.
   */
  const sendFile = async (name: string, upload: (onProgress: (status: string) => void) => Promise<FileMessageBody>, replyTo: string | null = null, label?: string) => {
    const line = pendingLine(label ?? `📎 ${safeFileName(name)}`, replyTo)
    lines.push(line)
    emit()
    let uploaded: FileMessageBody | null = null
    try {
      uploaded = await upload((status) => {
        line.progress = status
        emit()
      })
      line.file = uploaded
      line.progress = ''
      await deliver(line, uploaded, false)
    } catch (error) {
      line.pending = false
      line.failed = error instanceof Error && error.message ? error.message : 'File gagal dikirim'
    }
    line.progress = ''
    if (line.failed && uploaded) deps.deleteRemoteFile?.(uploaded.id).catch(() => undefined)
    lines = [...lines]
    emit()
  }

  /** Hapus pesan sendiri untuk semua anggota. Cache lokal disamakan agar ciphertext tidak tertinggal. */
  const remove = async (key: string): Promise<boolean> => {
    const line = lines.find((l) => l.key === key)
    if (!line?.id) return false
    const ok = await deps.rpc<boolean>('seru24_delete_message', { p_message_id: line.id }).catch(() => false)
    if (!ok) return false
    if (line.file) await deps.deleteRemoteFile?.(line.file.id).catch(() => undefined)
    const cached = all.find((m) => m.client_msg_id === key)
    if (cached) await upsert(markMessageDeleted(cached))
    else {
      line.deleted = true
      line.text = null
      emit()
    }
    return true
  }

  const quote = (line: GroupLine) => {
    const target = line.replyTo ? lines.find((l) => l.id === line.replyTo) : undefined
    return { who: !target ? '' : target.mine ? 'Anda' : target.sender, snippet: replySnippet(target) }
  }

  /** Dekripsi seluruh pesan di perangkat sekali per sesi pencarian (hanya di memori). */
  const buildSearchPool = async (): Promise<GroupLine[]> => {
    const rows = all.filter(live)
    const out: GroupLine[] = []
    for (let i = 0; i < rows.length; i += SEARCH_BATCH) {
      out.push(...(await Promise.all(rows.slice(i, i + SEARCH_BATCH).map(toLine))))
    }
    return out
  }

  /** Pastikan pesan ada di layar (muat dari cache sekitar pesan itu bila belum); false bila tidak ditemukan. */
  const ensureLoaded = async (key: string): Promise<boolean> => {
    if (lines.some((l) => l.key === key)) return true
    const ordered = all.filter(live).sort((a, b) => a.seq - b.seq)
    const index = ordered.findIndex((m) => m.client_msg_id === key)
    if (index < 0) return false
    const start = Math.max(0, index - 10)
    const pending = lines.filter((l) => l.pending)
    lines = [...(await Promise.all(ordered.slice(start, start + MAX_JUMP_MESSAGES).map(toLine))), ...pending]
    hasOlder = start > 0 || !serverExhausted
    emit()
    return true
  }

  /** Hapus riwayat di perangkat ini saja; pesan di server dan perangkat lain tidak ikut terhapus. */
  const clearLocal = async () => {
    const upTo = Math.max(lines.reduce((max, l) => (l.pending ? max : Math.max(max, l.seq)), 0), clearedUpToSeq)
    await deps.store.clear(upTo).catch(() => undefined)
    clearedUpToSeq = upTo
    deletedIds = new Set()
    all = []
    lines = []
    pinLines = []
    hasOlder = false
    emit()
  }

  return {
    subscribe,
    snapshot,
    init,
    dispose,
    loadOlder,
    onRealtime,
    refreshReads,
    resync,
    send,
    sendFile,
    schedule,
    scheduleFile,
    cancelScheduled,
    refreshScheduled,
    remove,
    quote,
    setMembers,
    togglePin,
    buildSearchPool,
    ensureLoaded,
    clearLocal,
    maxPins: MAX_PINS,
  }
}
