// Saran pengguna untuk memulai chat dan menambah anggota grup, bersama web dan mobile.
// Pencarian sebagian kata di username atau nama (server: seru24_suggest_users), maksimal 50; kata kunci kosong = semua.

import type { Rpc } from './account-core'
import type { FoundUser } from './chat-core'

/** Batas hasil per pencarian (server juga membatasi 50). */
export const SUGGEST_LIMIT = 50
/** Jeda sesudah berhenti mengetik sebelum mencari, supaya tidak memanggil server di tiap ketukan. */
export const SUGGEST_DEBOUNCE_MS = 250
export const MAX_QUERY_LENGTH = 30

/** Huruf kecil, tanpa "@" di depan, dan dipotong ke panjang maksimal (sama dengan server). */
const EXACT_USERNAME = /^[a-z0-9_]{3,30}$/

export const normalizeUserQuery = (raw: string): string => raw.trim().toLowerCase().replace(/^@/, '').slice(0, MAX_QUERY_LENGTH)

export const createUserSuggest = (rpc: Rpc) => {
  let latest = 0

  /** null = jawaban lama yang sudah digantikan pencarian lebih baru atau dibatalkan (abaikan). */
  const search = async (raw: string): Promise<FoundUser[] | null> => {
    const mine = ++latest
    const query = normalizeUserQuery(raw)
    let rows: FoundUser[]
    try {
      rows = await rpc<FoundUser[]>('seru24_suggest_users', { p_query: query, p_limit: SUGGEST_LIMIT })
    } catch (error) {
      // Server belum punya seru24_suggest_users (migrasi belum dijalankan): username utuh tetap bisa dicari persis seperti dulu.
      if (!EXACT_USERNAME.test(query)) throw error
      rows = await rpc<FoundUser[]>('seru24_search_user', { p_username: query })
    }
    return mine === latest ? (rows ?? []).slice(0, SUGGEST_LIMIT) : null
  }

  const cancel = () => {
    latest += 1
  }

  return { search, cancel }
}

/** Sembunyikan yang sudah dipilih / sudah jadi anggota. */
export const withoutIds = (rows: FoundUser[], ids: readonly string[]): FoundUser[] => {
  const hidden = new Set(ids)
  return rows.filter((row) => !hidden.has(row.id))
}
