import type { H3Error, H3Event } from 'h3'
import { clientIp } from './client-ip'
import { sanitizeLogText, sanitizeLogValue } from './log-sanitizer'
import { createRateLimiter } from './rate-limiter-core'
import { noteSecurityEvent } from './security-alert'

const MESSAGE_MAX = 500
const DETAIL_MAX = 300
const STACK_MAX = 1500
/** Batas tulis ke system_logs; jauh di bawah OUTBOUND_TIMEOUT_MS karena log tidak boleh menahan respons. */
export const LOG_WRITE_TIMEOUT_MS = 3000

type LogChannel = 'auth' | 'server' | 'security'

interface LogEntry {
  level: 'info' | 'warning' | 'error'
  channel: LogChannel
  event: string
  message: string
  /** null = kejadian tanpa jawaban penolakan (mis. pola serangan yang hanya dicatat). */
  status: number | null
  context: Record<string, unknown>
  userId?: string
}

/**
 * Tulis ke console (Vercel logs) dan seru24.system_logs lewat RPC khusus service_role.
 * Tanpa password, token, atau isi body permintaan; sisa data sensitif disamarkan log-sanitizer (OWASP ASVS V7.1.1).
 * trace_id menyambungkan baris ini dengan baris INBOUND/OUTBOUND dari plugin api-audit (ASVS V7.1.3).
 */
const writeLog = async (event: H3Event, entry: LogEntry) => {
  const message = sanitizeLogText(entry.message).slice(0, MESSAGE_MAX)
  const context = sanitizeLogValue({ trace_id: event.context.traceId ?? null, ...entry.context }) as Record<string, unknown>
  const line = `[seru24] ${entry.level} ${entry.channel}.${entry.event} ${message} ${JSON.stringify(context)}`
  if (entry.level === 'error') console.error(line)
  else console.warn(line)

  const client = serviceClient(event)
  if (!client) return

  const { error } = await client
    .rpc('seru24_server_log', {
      p_level: entry.level,
      p_event: entry.event,
      p_message: message,
      p_context: context,
      p_status: entry.status,
      p_ip: clientIp(event) ?? null,
      p_user_agent: getRequestHeader(event, 'user-agent') ?? null,
      p_channel: entry.channel,
      p_user: entry.userId ?? (event.context.auditUserId as string | undefined) ?? null,
    })
    // database yang hang tidak boleh menahan jawaban ke pengguna sampai batas panggilan keluar (20 dtk): baris console di atas
    // tetap ada di Vercel Logs (OWASP ASVS V11.1.4, CWE-400)
    .abortSignal(AbortSignal.timeout(LOG_WRITE_TIMEOUT_MS))
    .then((res) => res, (e: unknown) => ({ error: e as Error }))
  if (error) console.error(`[seru24] gagal menulis system_logs: ${error.message}`)
}

const routeOf = (event: H3Event) => `${event.method} ${event.path.split('?')[0]}`

const causeMessage = (error: H3Error) =>
  error.cause instanceof Error ? error.cause.message.slice(0, DETAIL_MAX) : null

/** Kejadian autentikasi (OWASP ASVS V7.2.1). */
export const logAuthEvent = (
  event: H3Event,
  level: 'info' | 'warning',
  code: string,
  message: string,
  status: number,
  userId?: string,
) => writeLog(event, { level, channel: 'auth', event: code, message, status, context: {}, userId })

/** Keputusan autentikasi yang berhasil, mis. login_success. */
export const logAuthSuccess = (event: H3Event, code: string, userId: string, message: string) =>
  logAuthEvent(event, 'info', code, message, 200, userId)

// Kejadian keamanan (permintaan diblokir, batas laju, pola serangan) ditulis ke database paling banyak sekali per menit
// per jenis + IP: banjir permintaan tidak boleh berubah menjadi banjir tulisan ke database tier gratis (CWE-400).
const securityLogSample = createRateLimiter(1, 60_000)

/**
 * Kejadian keamanan: security_input_blocked, security_input_detected, rate_limit_exceeded.
 * context hanya berisi nama field/parameter dan jenis pelanggaran, tidak pernah nilainya (OWASP ASVS V7.1.1).
 */
export const logSecurityEvent = async (
  event: H3Event,
  code: string,
  status: number | null,
  context: Record<string, unknown>,
) => {
  // penghitung email darurat melihat SEMUA kejadian, sebelum penyaringan sekali-per-menit di bawah
  await noteSecurityEvent(event, code)
  if (!securityLogSample(`${code}:${clientIp(event) ?? 'unknown'}`).allowed) return
  await writeLog(event, {
    level: 'warning',
    channel: 'security',
    event: code,
    message: `${routeOf(event)}: ${code}`,
    status,
    context,
  })
}

export interface LoggedHandlerOptions {
  /** event_code untuk permintaan yang ditolak (4xx); false = tidak dicatat. */
  rejectedEvent?: string | false
  channel?: LogChannel
  /** false = batas laju diperiksa pemanggil sendiri (handler terenkripsi: identitas ada di dalam body). */
  rateLimited?: boolean
}

/**
 * defineEventHandler + pencatatan:
 *  - 4xx: dicatat sebagai warning (mis. login_failed) beserta alasan asli, lalu diteruskan apa adanya.
 *  - 5xx/error tak terduga: dicatat sebagai error, client hanya menerima log_id.
 */
export const defineLoggedHandler = <T>(
  handler: (event: H3Event) => Promise<T>,
  options: LoggedHandlerOptions = {},
) =>
  defineEventHandler(async (event) => {
    try {
      if (options.rateLimited !== false) await enforceRateLimit(event, bearerToken(event))
      return await handler(event)
    } catch (error) {
      if (isError(error) && error.statusCode < 500) {
        // 429 tidak dicatat: banjir permintaan tidak boleh berubah menjadi banjir tulisan log ke database
        if (options.rejectedEvent !== false && error.statusCode !== 429) {
          await writeLog(event, {
            level: 'warning',
            channel: options.channel ?? 'server',
            event: options.rejectedEvent ?? 'request_rejected',
            message: `${routeOf(event)}: ${error.statusMessage ?? 'ditolak'}`,
            status: error.statusCode,
            context: { reason: causeMessage(error) },
          })
        }
        throw error
      }

      const logId = crypto.randomUUID()
      const err = error instanceof Error ? error : new Error(String(error))
      await writeLog(event, {
        level: 'error',
        channel: 'server',
        event: 'server_error',
        message: `${routeOf(event)}: ${err.message}`,
        status: 500,
        context: { log_id: logId, stack: err.stack?.slice(0, STACK_MAX) ?? null },
      })
      throw createError({ statusCode: 500, statusMessage: 'Terjadi kesalahan server', data: { log_id: logId } })
    }
  })
