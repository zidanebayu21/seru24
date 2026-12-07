// Batas waktu panggilan keluar (Supabase, Google Drive, FCM): layanan yang lambat atau macet tidak boleh menahan
// fungsi serverless sampai habis waktu dan menumpuk koneksi. Rujukan: OWASP ASVS V11.1.4, CWE-400, CWE-1088.

export const OUTBOUND_TIMEOUT_MS = 20_000
// potongan dokumen 3 MiB ke/dari Drive butuh waktu lebih lama pada jaringan pelan
export const UPLOAD_TIMEOUT_MS = 60_000

/** fetch dengan AbortSignal.timeout; signal milik pemanggil tetap dihormati. */
export const timedFetch = (timeoutMs: number): typeof fetch => (input, init = {}) => {
  const timeout = AbortSignal.timeout(timeoutMs)
  return globalThis.fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
}

export const fetchWithTimeout = timedFetch(OUTBOUND_TIMEOUT_MS)
