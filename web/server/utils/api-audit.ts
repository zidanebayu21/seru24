import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'
import { clientIp } from './client-ip'
import { sanitizeLogValue } from './log-sanitizer'

// Jejak audit setiap permintaan /api/*: trace_id dibuat server (nilai dari klien diabaikan supaya tidak bisa
// menyisipkan baris palsu ke log, CWE-117), dikirim balik di header x-request-id, dan ikut di setiap baris log.
// Saat permintaan selesai ditulis satu baris ke console (log Vercel), tidak ke database: kuota Supabase tier gratis
// hanya dipakai untuk penolakan, error, dan kejadian keamanan (logger.ts).
// Rujukan: OWASP ASVS V7.1.3, V7.1.4, V7.2.2; NIST SP 800-92 §2.2.

const UA_MAX = 200

/** Dipanggil di awal (hook "request"), sebelum middleware penjaga. */
export const startApiAudit = (event: H3Event) => {
  const traceId = randomUUID()
  event.context.traceId = traceId
  event.context.auditStartedAt = performance.now()
  clientIp(event)
  setResponseHeader(event, 'x-request-id', traceId)
  // jawaban API berisi data pribadi: jangan disimpan cache perantara (ASVS V8.1.1); handler publik menimpanya sendiri
  setResponseHeader(event, 'cache-control', 'no-store')
}

export interface AuditLine {
  trace_id: string
  method: string
  path: string
  status: number
  user_id: string | null
  ip: string | null
  ua: string
  duration_ms: number
}

/** Ringkasan permintaan (path tanpa query, nilai sensitif disamarkan). */
export const auditLine = (event: H3Event, status = event.node.res.statusCode): AuditLine => ({
  trace_id: String(event.context.traceId),
  method: event.method,
  path: event.path.split('?')[0]!.slice(0, 200),
  status,
  user_id: (event.context.auditUserId as string | undefined) ?? null,
  ip: clientIp(event) ?? null,
  ua: (getRequestHeader(event, 'user-agent') ?? '').slice(0, UA_MAX),
  duration_ms: Math.round(performance.now() - Number(event.context.auditStartedAt ?? performance.now())),
})

/**
 * Dipanggil sekali per permintaan: hook "afterResponse" untuk jawaban sukses, hook "error" untuk jawaban error
 * (Nitro tidak memanggil afterResponse di jalur error, termasuk penolakan oleh middleware penjaga).
 */
export const finishApiAudit = (event: H3Event, status?: number) => {
  if (!event.context.traceId || event.context.auditDone) return
  event.context.auditDone = true
  console.info(`[seru24] api ${JSON.stringify(sanitizeLogValue(auditLine(event, status)))}`)
}
