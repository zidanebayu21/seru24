// Penyamaran data sensitif sebelum ditulis ke log (console Vercel dan seru24.system_logs).
// Token, JWT, kunci, dan rahasia disamarkan penuh; email dan nomor HP disamarkan sebagian supaya masih bisa ditelusuri
// tanpa membuka data pribadi. Rujukan: OWASP ASVS V7.1.1, V7.1.2; CWE-532; UU 27/2022 (PDP) Pasal 16 ayat (2) dan
// Pasal 35 (pelindungan dan kerahasiaan data pribadi).

const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g
const BEARER = /\b(Bearer|Basic)\s+[\w.~+/=-]+/gi
const SECRET_LIKE = /[A-Za-z0-9+/_-]{40,}={0,2}/g
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const EMAIL = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g
const PHONE = /(?<!\d)((?:\+?62|0)8\d{2})\d{4,8}(\d{2})(?!\d)/g
const SENSITIVE_KEY = /pass|secret|token|authorization|cookie|salt|private|api_?key|signature/i
const MAX_DEPTH = 4

// Rangkaian panjang campuran huruf besar, kecil, dan angka = kemungkinan rahasia base64; path dan UUID dibiarkan.
const maskSecretLike = (match: string) =>
  !UUID.test(match) && /\d/.test(match) && /[A-Z]/.test(match) && /[a-z]/.test(match) ? '[secret]' : match

export const sanitizeLogText = (text: string): string =>
  text
    .replace(JWT, '[jwt]')
    .replace(BEARER, '$1 [token]')
    .replace(SECRET_LIKE, maskSecretLike)
    .replace(EMAIL, '$1***@$2')
    .replace(PHONE, '$1****$2')

/** Salin context log: nilai berkunci sensitif diganti [redacted], teks lain disamarkan dengan sanitizeLogText. */
export const sanitizeLogValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return sanitizeLogText(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[nested]'
  if (Array.isArray(value)) return value.map((item) => sanitizeLogValue(item, depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? '[redacted]' : sanitizeLogValue(item, depth + 1)]),
  )
}
