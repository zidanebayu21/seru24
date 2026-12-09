// Pemeriksaan database untuk /api/health (monitor uptime). Memakai API admin Auth: jalur yang sama dengan login, hanya
// membaca satu baris, dan hasilnya tidak pernah dikirim ke klien. Rujukan: OWASP ASVS V11.1.4 dan CWE-400 (batas waktu, tidak menumpuk).

export const DB_CHECK_TIMEOUT_MS = 5000
/** Hasil dipakai ulang selama jeda ini, sehingga banyaknya pemanggil (atau monitor) tidak menambah beban database kecil. */
export const DB_CHECK_CACHE_MS = 30_000

interface AuthProbe {
  auth: { admin: { listUsers: (params: { page: number; perPage: number }) => PromiseLike<{ error: unknown }> } }
}

let cached: { at: number; ok: boolean } | null = null

/** true bila database menjawab tanpa error dalam batas waktu; error maupun waktu habis dihitung gagal. */
export const databaseAnswers = async (client: AuthProbe, timeoutMs = DB_CHECK_TIMEOUT_MS): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  const probe = Promise.resolve(client.auth.admin.listUsers({ page: 1, perPage: 1 })).then(
    ({ error }) => !error,
    () => false,
  )
  try {
    return await Promise.race([probe, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** databaseAnswers dengan cache DB_CHECK_CACHE_MS (berhasil maupun gagal). */
export const cachedDatabaseAnswers = async (client: AuthProbe, now = Date.now()): Promise<boolean> => {
  if (cached && now - cached.at < DB_CHECK_CACHE_MS) return cached.ok
  const ok = await databaseAnswers(client)
  cached = { at: now, ok }
  return ok
}

export const clearDatabaseCheckCache = () => {
  cached = null
}
