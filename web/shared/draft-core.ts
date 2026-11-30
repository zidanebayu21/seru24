/**
 * Draf pesan yang belum dikirim, per percakapan (chat 1-ke-1 maupun grup), dipakai bersama web dan mobile.
 * Draf adalah teks polos, jadi penyimpanannya dipilih pemanggil: secure storage di HP, sessionStorage di web
 * (hilang saat tab ditutup, tidak tertinggal di disk). OWASP ASVS V8.3.4 (data sensitif di sisi klien dibatasi masa simpannya).
 */
export interface DraftStore {
  get: (name: string) => string | null | Promise<string | null>
  /** value kosong = hapus draf */
  set: (name: string, value: string) => void | Promise<void>
}

const SAVE_DELAY_MS = 400

export const draftKey = (conversationId: string) => `seru24:draft:${conversationId}`

export const createDraftKeeper = (store: DraftStore, conversationId: string, delayMs = SAVE_DELAY_MS) => {
  const key = draftKey(conversationId)
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: string | null = null

  const write = async () => {
    clearTimeout(timer)
    timer = undefined
    if (pending === null) return
    const value = pending
    pending = null
    try {
      await store.set(key, value)
    } catch {
      // draf hanya kemudahan; gagal menyimpan tidak boleh mengganggu mengetik
    }
  }

  return {
    /** Draf tersimpan, atau '' bila tidak ada / penyimpanan tidak bisa dibaca. */
    load: async (): Promise<string> => {
      try {
        return (await store.get(key)) ?? ''
      } catch {
        return ''
      }
    },
    /** Disimpan setelah berhenti mengetik sebentar, bukan di tiap ketukan. */
    save: (text: string) => {
      pending = text
      clearTimeout(timer)
      timer = setTimeout(() => void write(), delayMs)
    },
    /** Simpan sekarang (dipanggil saat layar ditutup, supaya ketikan terakhir tidak hilang). */
    flush: write,
  }
}
