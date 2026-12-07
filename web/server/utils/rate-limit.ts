import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'
import { clientIp } from './client-ip'
import { logSecurityEvent } from './logger'
import { createRateLimiter } from './rate-limiter-core'

// Batas laju per menit: sudah login = per pengguna + IP, belum login = per IP (lebih ketat di /api/auth/*), ditambah
// batas per akun untuk prelogin/login/lupa password supaya berganti IP tidak bisa dipakai menebak password satu akun.
// Pengguna dikenali hanya dari access token yang diverifikasi Supabase; token palsu atau kedaluwarsa dihitung
// sebagai belum login, sehingga tidak bisa dipakai untuk memperoleh batas yang lebih longgar.
// Batas sengaja longgar: banyak pengguna seluler berbagi satu IP publik (CGNAT), jadi pengguna wajar tidak tersentuh.
// Penyimpanan di memori per instance (serverless): batas efektif per instance; kegagalan login juga dihitung global di
// database (login-throttle.ts).
// Rujukan: OWASP ASVS V11.1.4 (anti-automation), V2.2.1; NIST SP 800-63B §5.2.2; RFC 6585 §4.
const WINDOW_MS = 60_000
const LOGGED_IN_LIMIT = 1000
const ANONYMOUS_LIMIT = 120
// login, daftar, lupa password, refresh sesi tanpa login (OWASP ASVS V2.2.1)
const ANONYMOUS_AUTH_LIMIT = 30
// satu akun (email/username) dari IP mana pun; login normal = 2 permintaan (prelogin + login)
const IDENTIFIER_LIMIT = 20

/** Batas yang berlaku, untuk ditampilkan di laporan (email cron). */
export const RATE_LIMITS = {
  loggedInPerMinute: LOGGED_IN_LIMIT,
  anonymousPerMinute: ANONYMOUS_LIMIT,
  anonymousAuthPerMinute: ANONYMOUS_AUTH_LIMIT,
  identifierPerMinute: IDENTIFIER_LIMIT,
}

const loggedInHit = createRateLimiter(LOGGED_IN_LIMIT, WINDOW_MS)
const anonymousHit = createRateLimiter(ANONYMOUS_LIMIT, WINDOW_MS)
const anonymousAuthHit = createRateLimiter(ANONYMOUS_AUTH_LIMIT, WINDOW_MS)
const identifierHit = createRateLimiter(IDENTIFIER_LIMIT, WINDOW_MS)

// Hasil verifikasi token disimpan sebentar agar tiap permintaan tidak memanggil Supabase dua kali.
const IDENTITY_TTL_MS = 60_000
const IDENTITY_CACHE_MAX = 5_000
const identities = new Map<string, { userId: string | null; expiresAt: number }>()

const verifiedUserId = async (event: H3Event, token: string): Promise<string | null> => {
  const cacheKey = createHash('sha256').update(token).digest('hex')
  const now = Date.now()
  const cached = identities.get(cacheKey)
  if (cached && cached.expiresAt > now) return cached.userId

  const userId = await userFromToken(event, token).then((user) => user.id, () => null)
  if (identities.size >= IDENTITY_CACHE_MAX) identities.delete(identities.keys().next().value as string)
  identities.set(cacheKey, { userId, expiresAt: now + IDENTITY_TTL_MS })
  return userId
}

export const bearerToken = (event: H3Event): string => {
  const header = getRequestHeader(event, 'authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
}

const rejectTooMany = async (event: H3Event, retryAfterSeconds: number, limiter: string): Promise<never> => {
  setResponseHeader(event, 'retry-after', retryAfterSeconds)
  await logSecurityEvent(event, 'rate_limit_exceeded', 429, { limiter })
  throw createError({ statusCode: 429, statusMessage: 'Terlalu banyak permintaan' })
}

/** Lempar 429 bila pemanggil melewati batas; token kosong atau tidak sah = belum login. */
export const enforceRateLimit = async (event: H3Event, token: unknown): Promise<void> => {
  const ip = clientIp(event) ?? 'unknown'
  const userId = typeof token === 'string' && token && token.length <= 4096 ? await verifiedUserId(event, token) : null
  // pemilik permintaan untuk baris audit (plugin api-audit) dan system_logs
  if (userId) event.context.auditUserId = userId
  const isAuthRoute = getRequestURL(event).pathname.startsWith('/api/auth/')
  const limiter = userId ? 'user' : (isAuthRoute ? 'auth' : 'anonymous')
  const result = userId ? loggedInHit(`${userId}:${ip}`) : (isAuthRoute ? anonymousAuthHit : anonymousHit)(ip)
  if (!result.allowed) await rejectTooMany(event, result.retryAfterSeconds, limiter)
}

/** Batas per akun (identifier sudah dinormalisasi parseIdentifier), berlaku dari IP mana pun. */
export const enforceIdentifierLimit = async (event: H3Event, identifier: string): Promise<void> => {
  const result = identifierHit(identifier)
  if (!result.allowed) await rejectTooMany(event, result.retryAfterSeconds, 'identifier')
}
