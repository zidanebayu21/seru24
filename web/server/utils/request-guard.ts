import type { H3Event } from 'h3'
import { BODY_RULES, FREE_TEXT_FIELDS, matchApiRoute, type ApiRoute } from './api-routes'
import { logSecurityEvent } from './logger'
import {
  checkBody,
  checkCookies,
  checkFields,
  checkHeaders,
  checkJsonText,
  checkQuery,
  detectAttackPattern,
  type GuardViolation,
} from './request-guard-core'

// Penjaga permintaan /api/* (dipanggil server/middleware/api-guard.ts sebelum handler, dan transport.ts setelah
// payload didekripsi). Penolakan dicatat sebagai security_input_blocked, pola serangan yang lolos validasi sebagai
// security_input_detected; yang dicatat hanya nama field/parameter, nilainya tidak (OWASP ASVS V7.1.1).
// Rujukan: OWASP ASVS V5.1, V13.1.5, V14.5; RFC 9110, RFC 9112 §6.1, RFC 6585 §5; CWE-20, CWE-113, CWE-444, CWE-915.

const STATUS_MESSAGE: Record<number, string> = {
  400: 'Permintaan tidak valid',
  404: 'Tidak ditemukan',
  405: 'Metode tidak diizinkan',
  413: 'Permintaan terlalu besar',
  414: 'Alamat permintaan terlalu panjang',
  415: 'Jenis konten tidak didukung',
  431: 'Header permintaan terlalu besar',
}

// path mentah yang mencoba melompati folder atau memakai encoding ganda (CWE-22)
const SUSPICIOUS_PATH = /\.\.|%2e|%2f|%5c|\\|\/\//i

const rejectRequest = async (event: H3Event, found: GuardViolation): Promise<never> => {
  await logSecurityEvent(event, 'security_input_blocked', found.status, { reason: found.code, field: found.field ?? null })
  throw createError({ statusCode: found.status, statusMessage: STATUS_MESSAGE[found.status] ?? 'Permintaan ditolak' })
}

const reportAttackPattern = async (event: H3Event, values: Iterable<string>, source: string) => {
  const kind = detectAttackPattern(values)
  if (kind) await logSecurityEvent(event, 'security_input_detected', null, { kind, source })
}

const splitPath = (path: string) => {
  const mark = path.indexOf('?')
  return mark === -1 ? { pathname: path, query: '' } : { pathname: path.slice(0, mark), query: path.slice(mark + 1) }
}

/** Rute yang cocok untuk permintaan ini (disimpan middleware; dihitung ulang bila dipanggil di luar middleware). */
const currentRoute = (event: H3Event): ApiRoute | null => {
  const stored = event.context.apiRoute as ApiRoute | undefined
  if (stored) return stored
  const match = matchApiRoute(splitPath(event.path).pathname, event.method)
  return match.kind === 'ok' ? match.route : null
}

/** Urutan: header, cookie, path + metode (404/405), query, body. Lempar error HTTP pada pelanggaran pertama. */
export const guardApiRequest = async (event: H3Event): Promise<void> => {
  const headers = event.node.req.headers
  const early = checkHeaders(event.node.req.rawHeaders ?? []) ?? checkCookies(headers.cookie)
  if (early) return rejectRequest(event, early)

  const { pathname, query } = splitPath(event.path)
  if (SUSPICIOUS_PATH.test(pathname)) return rejectRequest(event, { status: 400, code: 'path_invalid' })
  const match = matchApiRoute(pathname, event.method)
  if (match.kind === 'missing') return rejectRequest(event, { status: 404, code: 'route_unknown' })
  if (match.kind === 'method') {
    setResponseHeader(event, 'allow', match.allow)
    return rejectRequest(event, { status: 405, code: 'method_not_allowed', field: event.method.slice(0, 16) })
  }
  event.context.apiRoute = match.route

  const parsedQuery = checkQuery(query, match.route.query ?? [])
  const late = parsedQuery.violation ?? checkBody(BODY_RULES[match.route.body], {
    contentType: headers['content-type'],
    contentLength: headers['content-length'],
    transferEncoding: headers['transfer-encoding'],
  })
  if (late) return rejectRequest(event, late)

  const scanned = [...parsedQuery.values, headers['user-agent'] ?? '', headers.referer ?? '']
  await reportAttackPattern(event, scanned, 'request')
}

/** Payload terdekripsi: struktur JSON (kunci ganda, kedalaman), field di luar daftar rute, lalu deteksi pola. */
export const guardPayload = async (event: H3Event, plaintext: string, payload: Record<string, unknown>) => {
  const route = currentRoute(event)
  const found = checkJsonText(plaintext) ?? (route?.fields ? checkFields(payload, route.fields) : null)
  if (found) return rejectRequest(event, found)

  const texts = FREE_TEXT_FIELDS.map((field) => payload[field]).filter((value): value is string => typeof value === 'string')
  await reportAttackPattern(event, texts, 'payload')
}
