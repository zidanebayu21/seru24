import type { H3Event } from 'h3'
import { fileRpc, isMissingRpc } from './files'
import { keyedHash } from './keyed-hash'
import { logSecurityEvent } from './logger'

// Kegagalan login per akun dihitung global di database (rate limit di memori hanya per instance serverless).
// Setelah FAILURE_LIMIT kegagalan berturut-turut dalam WINDOW_SECONDS, login akun itu ditunda sampai jendela habis;
// login berhasil mengosongkan hitungan. Batas tinggi (NIST SP 800-63B §5.2.2: paling banyak 100) supaya pengguna yang
// salah ketik tidak terkunci, sementara tebakan otomatis tetap terhenti. Akun tak terdaftar dihitung dengan cara sama
// sehingga jawaban tidak membedakan akun ada/tidak (OWASP ASVS V2.2.1, V2.2.2; CWE-307).
// Database hanya ditulis saat gagal (dan sekali saat berhasil setelah ada kegagalan), hemat untuk tier gratis.
export const LOGIN_FAILURE_LIMIT = 100
export const LOGIN_FAILURE_WINDOW_SECONDS = 900

export interface LoginThrottle {
  key: string
  failures: number
}

interface ThrottleCheck {
  blocked: boolean
  failures: number
  retry_after_seconds?: number
}

/** 429 bila akun sedang ditunda; accountKey = email akun bila ada, selain itu identifier yang diketik. */
export const checkLoginThrottle = async (event: H3Event, accountKey: string): Promise<LoginThrottle> => {
  const key = keyedHash(event, 'seru24/v1/login-account', accountKey)
  let result: ThrottleCheck
  try {
    result = await fileRpc<ThrottleCheck>(event, 'seru24_login_throttle_check', {
      p_key: key,
      p_limit: LOGIN_FAILURE_LIMIT,
      p_window_seconds: LOGIN_FAILURE_WINDOW_SECONDS,
    })
  } catch (error) {
    // masa peralihan sebelum migrasi 20261207100000 dijalankan: login tetap jalan
    if (isMissingRpc(error)) return { key, failures: 0 }
    throw error
  }
  if (result.blocked) {
    setResponseHeader(event, 'retry-after', result.retry_after_seconds ?? LOGIN_FAILURE_WINDOW_SECONDS)
    await logSecurityEvent(event, 'login_throttled', 429, {})
    throw createError({ statusCode: 429, statusMessage: 'Terlalu banyak percobaan login. Coba lagi beberapa menit lagi.' })
  }
  return { key, failures: result.failures }
}

/** Catat satu kegagalan; galat database tidak boleh mengubah jawaban login. */
export const recordLoginFailure = (event: H3Event, throttle: LoginThrottle) =>
  fileRpc(event, 'seru24_login_throttle_fail', { p_key: throttle.key, p_window_seconds: LOGIN_FAILURE_WINDOW_SECONDS })
    .then(() => undefined, () => undefined)

/** Kosongkan hitungan setelah login berhasil (hanya bila sebelumnya ada kegagalan). */
export const clearLoginFailures = async (event: H3Event, throttle: LoginThrottle) => {
  if (throttle.failures > 0) {
    await fileRpc(event, 'seru24_login_throttle_clear', { p_key: throttle.key }).then(() => undefined, () => undefined)
  }
}
