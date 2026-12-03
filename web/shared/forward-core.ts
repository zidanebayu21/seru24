// Kirim ke tujuan mana pun (chat 1-ke-1 atau grup) dari luar layar percakapan: dipakai "Teruskan pesan" dan
// "Bagikan ke seru24", bersama web dan mobile. Semua tetap dienkripsi di perangkat ini dengan kunci tujuan masing-masing;
// file diteruskan dengan mengunduh dan mendekripsinya lalu mengunggah ulang ke tujuan (lampiran terikat pada satu percakapan).

import type { Conversation } from './chat-core'
import { peerLabel } from './chat-core'
import type { FileMessageBody } from './file-core'
import type { GroupSummary } from './group-core'

export type Destination =
  | { kind: 'direct'; conversationId: string; peerId: string; label: string }
  | { kind: 'group'; conversationId: string; label: string }

/** Tujuan yang tidak ditampilkan: chat dengan akun yang diblokir. */
export const destinationsFrom = (
  conversations: Conversation[],
  groupsWithNames: Array<{ group: GroupSummary; name: string }>,
): Destination[] => [
  ...groupsWithNames.map(({ group, name }): Destination => ({ kind: 'group', conversationId: group.id, label: name })),
  ...conversations
    .filter((c) => !c.peer_blocked)
    .map((c): Destination => ({ kind: 'direct', conversationId: c.id, peerId: c.peer_id, label: peerLabel(c) })),
]

/** Saring tujuan menurut kata kunci pada nama (tanpa memedulikan huruf besar/kecil). */
export const filterDestinations = (list: Destination[], query: string): Destination[] => {
  const q = query.trim().toLowerCase()
  return q ? list.filter((d) => d.label.toLowerCase().includes(q)) : list
}

/** Batas tujuan dalam satu kali teruskan, supaya tidak dipakai menyebar pesan ke banyak orang sekaligus. */
export const MAX_FORWARD_TARGETS = 5

interface SendResult {
  ok: boolean
  code?: string
  id?: string
}

type Sealed = Record<string, unknown>

export interface ForwardDeps {
  rpc: <T>(fn: string, args?: Record<string, unknown>) => Promise<T>
  e2ee: {
    encryptText: (conversationId: string, peerId: string, text: string, refreshPeer?: boolean) => Promise<Sealed>
    encryptFile: (conversationId: string, peerId: string, file: FileMessageBody, refreshPeer?: boolean) => Promise<Sealed>
  }
  groups: {
    getGroup: (conversationId: string) => Promise<{ key_epoch: number }>
    encryptText: (conversationId: string, keyEpoch: number, text: string) => Promise<Sealed>
    encryptFile: (conversationId: string, keyEpoch: number, file: FileMessageBody) => Promise<Sealed>
  }
  /** Unduh + dekripsi file sumber lalu unggah ulang ke tujuan; mengembalikan metadata lampiran baru. */
  copyFile: (destinationConversationId: string, file: FileMessageBody, onProgress?: (status: string) => void) => Promise<FileMessageBody>
  /** Hapus lampiran di server bila pesannya gagal terkirim (jangan tinggalkan file yatim). */
  deleteRemoteFile?: (id: string) => Promise<void>
  /** Beri tahu server agar mengirim push ke penerima (best-effort). */
  notifySent?: (conversationId: string, messageId: string) => void
}

export const FORWARD_ERRORS: Record<string, string> = {
  not_member: 'Anda bukan anggota percakapan ini.',
  unavailable: 'Pesan tidak dapat dikirim ke tujuan ini.',
  stale_key: 'Kunci tujuan berubah. Coba lagi.',
  stale_epoch: 'Kunci grup baru saja berubah. Coba lagi.',
  rate_limited: 'Terlalu banyak pesan. Tunggu sebentar.',
  invalid_attachment: 'Lampiran ditolak server.',
}

export const forwardErrorText = (code: string | undefined) => FORWARD_ERRORS[code ?? ''] ?? 'Gagal mengirim'

export const createForwarder = (deps: ForwardDeps) => {
  /** Enkripsi untuk tujuan lalu kirim; kunci yang basi (stale_key / stale_epoch) diperbarui dan dicoba sekali lagi. */
  const deliver = async (
    dest: Destination,
    sealFor: (refresh: boolean) => Promise<Sealed>,
  ): Promise<SendResult> => {
    const attempt = async (refresh: boolean): Promise<SendResult> => {
      const params = await sealFor(refresh)
      return deps.rpc<SendResult>(dest.kind === 'group' ? 'seru24_send_group_message' : 'seru24_send_message', params)
    }
    let result = await attempt(false)
    if (!result.ok && (result.code === 'stale_key' || result.code === 'stale_epoch')) result = await attempt(true)
    if (result.ok && result.id) deps.notifySent?.(dest.conversationId, result.id)
    return result
  }

  const sendText = async (dest: Destination, text: string): Promise<SendResult> => {
    const clean = text.trim()
    if (!clean) return { ok: false, code: 'invalid_input' }
    return deliver(dest, async (refresh) =>
      dest.kind === 'group'
        ? deps.groups.encryptText(dest.conversationId, (await deps.groups.getGroup(dest.conversationId)).key_epoch, clean)
        : deps.e2ee.encryptText(dest.conversationId, dest.peerId, clean, refresh),
    )
  }

  /** Best-effort: gagal menghapus salinan tidak boleh menutupi alasan gagal kirim yang sebenarnya. */
  const removeCopy = async (id: string) => {
    await deps.deleteRemoteFile?.(id).catch(() => undefined)
  }

  /** Teruskan file: salin ke tujuan lalu kirim pesan file; file salinan dihapus bila pesannya gagal. */
  const sendFileCopy = async (dest: Destination, file: FileMessageBody, onProgress?: (status: string) => void): Promise<SendResult> => {
    const copy = await deps.copyFile(dest.conversationId, file, onProgress)
    try {
      const result = await deliver(dest, async (refresh) =>
        dest.kind === 'group'
          ? deps.groups.encryptFile(dest.conversationId, (await deps.groups.getGroup(dest.conversationId)).key_epoch, copy)
          : deps.e2ee.encryptFile(dest.conversationId, dest.peerId, copy, refresh),
      )
      if (!result.ok) await removeCopy(copy.id)
      return result
    } catch (error) {
      await removeCopy(copy.id)
      throw error
    }
  }

  return { sendText, sendFileCopy }
}

/** Isi yang diteruskan: teks, atau satu file. */
export type ForwardPayload = { text: string } | { file: FileMessageBody }

export interface ForwardOutcome {
  destination: Destination
  ok: boolean
  message: string
}

/**
 * Kirim satu isi ke beberapa tujuan, satu per satu (urut, supaya satu kegagalan tidak menghentikan yang lain).
 * onProgress dipanggil sebelum tiap tujuan dengan teks status.
 */
export const forwardToAll = async (
  forwarder: ReturnType<typeof createForwarder>,
  destinations: Destination[],
  payload: ForwardPayload,
  onProgress?: (status: string) => void,
): Promise<ForwardOutcome[]> => {
  const outcomes: ForwardOutcome[] = []
  for (const destination of destinations.slice(0, MAX_FORWARD_TARGETS)) {
    onProgress?.(`Mengirim ke ${destination.label}…`)
    try {
      const result = 'text' in payload
        ? await forwarder.sendText(destination, payload.text)
        : await forwarder.sendFileCopy(destination, payload.file, (status) => onProgress?.(`${destination.label}: ${status}`))
      outcomes.push({ destination, ok: result.ok, message: result.ok ? 'Terkirim' : forwardErrorText(result.code) })
    } catch (error) {
      outcomes.push({ destination, ok: false, message: error instanceof Error && error.message ? error.message : 'Gagal mengirim' })
    }
  }
  return outcomes
}
