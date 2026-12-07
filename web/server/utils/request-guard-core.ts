// Pemeriksaan permintaan /api/* tanpa ketergantungan h3, supaya mudah dites. Pemanggil (request-guard.ts) mengubah
// hasilnya menjadi jawaban HTTP. Batas sengaja longgar: jauh di atas pemakaian web dan aplikasi Android, sehingga hanya
// permintaan buatan yang tertolak.
// Rujukan: OWASP ASVS V5.1.1-V5.1.4, V13.1.5, V14.5; RFC 9110, RFC 9112, RFC 6585; CWE-113, CWE-235, CWE-400, CWE-444.

export interface GuardViolation {
  status: number
  /** event_code di system_logs, mis. header_too_large. */
  code: string
  /** Nama header/parameter/field yang bermasalah; nilainya tidak pernah ikut dicatat. */
  field?: string
}

export const HEADER_LIMITS = { count: 100, valueBytes: 4096, totalBytes: 32_768, cookieBytes: 8192 }
export const QUERY_LIMITS = { bytes: 4096, params: 50, valueBytes: 2048 }
export const JSON_LIMITS = { depth: 6, keys: 64 }

// Header yang hanya boleh muncul sekali; versi ganda membuka celah perbedaan tafsir antar-proxy (request smuggling).
const SINGLETON_HEADERS = new Set([
  'authorization', 'content-length', 'content-type', 'host', 'origin', 'transfer-encoding', 'x-upload-offset',
  'sec-fetch-site',
])
// RFC 9110 §5.1 (token) dan §5.5 (field value tanpa CR, LF, NUL): mencegah response splitting (CWE-113).
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const HEADER_VALUE_FORBIDDEN = /[\r\n\0]/
const REFRESH_COOKIE = '__Host-seru24_rt'

const violation = (status: number, code: string, field?: string): GuardViolation => ({ status, code, field })

/** rawHeaders Node: [nama, nilai, nama, nilai, ...] apa adanya, termasuk header ganda. */
export const checkHeaders = (rawHeaders: readonly string[]): GuardViolation | null => {
  if (rawHeaders.length / 2 > HEADER_LIMITS.count) return violation(431, 'header_too_many')
  const seen = new Set<string>()
  let total = 0
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = String(rawHeaders[i]).toLowerCase()
    const value = String(rawHeaders[i + 1] ?? '')
    total += name.length + value.length
    if (!HEADER_NAME.test(name) || HEADER_VALUE_FORBIDDEN.test(value)) return violation(400, 'header_invalid', name)
    const limit = name === 'cookie' ? HEADER_LIMITS.cookieBytes : HEADER_LIMITS.valueBytes
    if (Buffer.byteLength(value) > limit) return violation(431, 'header_too_large', name)
    if (SINGLETON_HEADERS.has(name)) {
      if (seen.has(name)) return violation(400, 'header_duplicate', name)
      seen.add(name)
    }
  }
  if (total > HEADER_LIMITS.totalBytes) return violation(431, 'header_too_large')
  // RFC 9112 §6.1: Transfer-Encoding bersama Content-Length = indikasi request smuggling (CWE-444)
  if (seen.has('transfer-encoding') && seen.has('content-length')) return violation(400, 'header_smuggling', 'transfer-encoding')
  return null
}

/** Cookie refresh ganda (cookie tossing) ditolak; cookie lain diabaikan karena server tidak membacanya. */
export const checkCookies = (cookieHeader: string | undefined): GuardViolation | null => {
  if (!cookieHeader) return null
  const refreshCount = cookieHeader.split(';').filter((part) => part.split('=')[0]?.trim() === REFRESH_COOKIE).length
  return refreshCount > 1 ? violation(400, 'cookie_duplicate', REFRESH_COOKIE) : null
}

const decodeQueryPart = (part: string): string | null => {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '))
  } catch {
    return null
  }
}

export interface ParsedQuery {
  violation: GuardViolation | null
  values: string[]
}

/**
 * Query mentah (tanpa "?"): batas ukuran (414), encoding rusak dan parameter ganda / HTTP Parameter Pollution (400),
 * serta parameter di luar daftar rute (400). values = nilai yang sudah didekode untuk deteksi pola.
 */
export const checkQuery = (rawQuery: string, allowed: readonly string[]): ParsedQuery => {
  const result = (v: GuardViolation | null, values: string[] = []): ParsedQuery => ({ violation: v, values })
  if (!rawQuery) return result(null)
  if (Buffer.byteLength(rawQuery) > QUERY_LIMITS.bytes) return result(violation(414, 'query_too_large'))
  const pairs = rawQuery.split('&').filter(Boolean)
  if (pairs.length > QUERY_LIMITS.params) return result(violation(414, 'query_too_many'))

  const seen = new Set<string>()
  const values: string[] = []
  for (const pair of pairs) {
    const [rawName = '', ...rest] = pair.split('=')
    const name = decodeQueryPart(rawName)
    const value = decodeQueryPart(rest.join('='))
    if (name === null || value === null) return result(violation(400, 'query_encoding', name ?? undefined))
    if (Buffer.byteLength(value) > QUERY_LIMITS.valueBytes) return result(violation(414, 'query_too_large', name))
    if (seen.has(name)) return result(violation(400, 'query_duplicate', name))
    if (!allowed.includes(name)) return result(violation(400, 'query_unknown', name))
    seen.add(name)
    values.push(value)
  }
  return result(null, values)
}

/** Media type tanpa parameter, huruf kecil: "text/plain; charset=UTF-8" -> "text/plain". */
export const mediaType = (contentType: string | undefined) => (contentType ?? '').split(';')[0]!.trim().toLowerCase()

export interface BodyRule {
  /** Media type wajib; null = rute tanpa body. */
  contentType: string | null
  maxBytes: number
}

export interface BodyHeaders {
  contentType?: string
  contentLength?: string
  transferEncoding?: string
}

/**
 * Body dinilai dari header sebelum dibaca: rute tanpa body tidak boleh membawa body (400), media type wajib cocok
 * (415, RFC 9110 §15.5.16), dan Content-Length di atas batas langsung ditolak (413, RFC 9110 §15.5.14).
 */
export const checkBody = (rule: BodyRule, headers: BodyHeaders): GuardViolation | null => {
  const length = headers.contentLength === undefined ? null : Number(headers.contentLength)
  if (length !== null && (!Number.isSafeInteger(length) || length < 0)) return violation(400, 'body_length_invalid', 'content-length')
  const hasBody = Boolean(headers.transferEncoding) || (length ?? 0) > 0
  if (rule.contentType === null) return hasBody ? violation(400, 'body_unexpected') : null
  if (length !== null && length > rule.maxBytes) return violation(413, 'body_too_large')
  if (hasBody && mediaType(headers.contentType) !== rule.contentType) return violation(415, 'content_type_unsupported', 'content-type')
  return null
}

/**
 * Struktur JSON payload terdekripsi: kunci ganda pada objek yang sama, kedalaman, dan jumlah kunci (JSON bomb).
 * JSON.parse diam-diam memakai kunci terakhir, jadi pengecekan dilakukan pada teks aslinya.
 */
export const checkJsonText = (json: string): GuardViolation | null => {
  const stack: Array<{ keys: Set<string> | null; expectKey: boolean }> = []
  let totalKeys = 0
  for (let i = 0; i < json.length; i++) {
    const ch = json[i]
    if (ch === '{' || ch === '[') {
      stack.push({ keys: ch === '{' ? new Set() : null, expectKey: ch === '{' })
      if (stack.length > JSON_LIMITS.depth) return violation(400, 'json_too_deep')
    } else if (ch === '}' || ch === ']') {
      stack.pop()
    } else if (ch === ',') {
      const top = stack.at(-1)
      if (top?.keys) top.expectKey = true
    } else if (ch === '"') {
      const start = i
      for (i++; i < json.length && json[i] !== '"'; i++) {
        if (json[i] === '\\') i++
      }
      const top = stack.at(-1)
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(json.slice(start, i + 1)) as string
        if (top.keys.has(key)) return violation(400, 'json_duplicate_key', key.slice(0, 40))
        top.keys.add(key)
        top.expectKey = false
        if (++totalKeys > JSON_LIMITS.keys) return violation(400, 'json_too_many_keys')
      }
    }
  }
  return null
}

/** Field payload di luar daftar endpoint ditolak (mass assignment, OWASP ASVS V5.1.2, CWE-915). */
export const checkFields = (payload: Record<string, unknown>, allowed: readonly string[]): GuardViolation | null => {
  const unknown = Object.keys(payload).find((key) => !allowed.includes(key))
  return unknown === undefined ? null : violation(400, 'field_unknown', unknown.slice(0, 40))
}

// Deteksi pola serangan umum. Hanya dicatat (SECURITY_INPUT_DETECTED), tidak menolak: validasi allowlist per field
// sudah menolak input yang salah format, sedangkan pola seperti ini sering cocok dengan teks wajar (OWASP ASVS V5.1.3).
const ATTACK_PATTERNS: Array<[string, RegExp]> = [
  ['xss', /<\s*\/?\s*(script|iframe|svg|img|object|embed)\b|javascript:|\bon[a-z]+\s*=/i],
  ['sqli', /\bunion\s+(all\s+)?select\b|\b(or|and)\s+['"]?\d+['"]?\s*=\s*['"]?\d|;\s*(drop|delete|insert|update|alter)\s|\b(sleep|benchmark|pg_sleep)\s*\(|'\s*--/i],
  ['traversal', /\.\.[/\\]|%2e%2e/i],
  ['command', /[;&|`]\s*(cat|ls|wget|curl|bash|sh|nc|powershell)\b|\$\(/i],
]

/** Jenis pola serangan pertama yang cocok di salah satu nilai; null bila bersih. */
export const detectAttackPattern = (values: Iterable<string>): string | null => {
  for (const value of values) {
    for (const [kind, pattern] of ATTACK_PATTERNS) {
      if (pattern.test(value)) return kind
    }
  }
  return null
}
