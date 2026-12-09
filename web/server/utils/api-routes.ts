// Daftar semua endpoint /api beserta metode, query, jenis body, dan field payload yang diizinkan.
// Rute baru di server/api wajib ditambahkan di sini (test/server/utils/api-routes.test.ts memastikannya).
// Rujukan: OWASP ASVS V5.1.2 (mass assignment), V13.1.5, V14.5.1; RFC 9110 §9.3.2 (HEAD), §15.5.6 (405 + Allow).
import { FILE_CHUNK_BYTES } from '#shared/file-core'
import type { BodyRule } from './request-guard-core'

export type ApiBody = 'none' | 'envelope' | 'binary'

export interface ApiRoute {
  path: RegExp
  method: 'GET' | 'POST' | 'PUT'
  query?: readonly string[]
  /** envelope = text/plain terenkripsi transport, binary = application/octet-stream. */
  body: ApiBody
  /** Field payload terdekripsi yang dibaca handler (hanya untuk body envelope). */
  fields?: readonly string[]
}

/** Batas body per jenis; envelope sama dengan MAX_ENVELOPE_LENGTH di transport.ts. */
export const ENVELOPE_MAX_BYTES = 16_384
export const BODY_RULES: Record<ApiBody, BodyRule> = {
  none: { contentType: null, maxBytes: 0 },
  envelope: { contentType: 'text/plain', maxBytes: ENVELOPE_MAX_BYTES },
  binary: { contentType: 'application/octet-stream', maxBytes: FILE_CHUNK_BYTES },
}

/** Field teks bebas di payload yang dipindai pola serangan; field lain berupa base64/angka dengan validasi ketat. */
export const FREE_TEXT_FIELDS: readonly string[] = ['identifier', 'email', 'username', 'display_name']

const UUID = '[0-9a-fA-F-]{36}'
// native/refresh_token: aplikasi Android (cadangan cookie di Keystore), lihat auth.ts wantsNativeToken
const NATIVE = ['native'] as const
const BACKUP = ['encrypted_keys', 'nonce'] as const

const route = (path: string, method: ApiRoute['method'], body: ApiBody, extra: Partial<ApiRoute> = {}): ApiRoute =>
  ({ path: new RegExp(`^/api/${path}$`), method, body, ...extra })

export const API_ROUTES: readonly ApiRoute[] = [
  route('app/latest', 'GET', 'none', { query: ['app'] }),
  route('auth/change-password', 'POST', 'envelope', {
    fields: ['access_token', 'old_auth_secret', 'new_auth_secret', 'new_auth_salt', ...BACKUP],
  }),
  route('auth/forgot-password', 'POST', 'envelope', { fields: ['identifier'] }),
  route('auth/login', 'POST', 'envelope', { fields: ['identifier', 'auth_secret', ...NATIVE] }),
  route('auth/logout', 'POST', 'envelope', { fields: ['access_token'] }),
  route('auth/logout-others', 'POST', 'envelope', { fields: ['access_token'] }),
  route('auth/prelogin', 'POST', 'envelope', { fields: ['identifier'] }),
  route('auth/refresh', 'POST', 'envelope', { fields: [...NATIVE, 'refresh_token'] }),
  route('auth/register', 'POST', 'envelope', {
    fields: ['email', 'username', 'display_name', 'auth_secret', 'auth_salt', ...NATIVE],
  }),
  route('auth/reset-password', 'POST', 'envelope', {
    fields: ['access_token', 'new_auth_secret', 'new_auth_salt', 'key_version', 'public_key', ...BACKUP],
  }),
  route('cron/daily-stats', 'GET', 'none', { query: ['day', 'dryRun'] }),
  route('crypto/public-key', 'GET', 'none'),
  route(`files/${UUID}/chunk`, 'GET', 'none', { query: ['part'] }),
  route(`files/${UUID}/chunk`, 'PUT', 'binary'),
  route('files/delete', 'POST', 'envelope', { fields: ['access_token', 'id'] }),
  route('files/start', 'POST', 'envelope', { fields: ['access_token', 'conversation_id', 'size'] }),
  route('health', 'GET', 'none'),
  route('push/notify', 'POST', 'envelope', { fields: ['access_token', 'conversation_id', 'message_id'] }),
]

export type RouteMatch =
  | { kind: 'ok'; route: ApiRoute }
  | { kind: 'method'; allow: string }
  | { kind: 'missing' }

/** Cocokkan path + metode. HEAD diperlakukan sama dengan GET (RFC 9110 §9.3.2). */
export const matchApiRoute = (pathname: string, method: string): RouteMatch => {
  const candidates = API_ROUTES.filter((r) => r.path.test(pathname))
  if (candidates.length === 0) return { kind: 'missing' }
  const wanted = method === 'HEAD' ? 'GET' : method
  const found = candidates.find((r) => r.method === wanted)
  if (found) return { kind: 'ok', route: found }
  const allow = candidates.flatMap((r) => (r.method === 'GET' ? ['GET', 'HEAD'] : [r.method]))
  return { kind: 'method', allow: allow.join(', ') }
}
