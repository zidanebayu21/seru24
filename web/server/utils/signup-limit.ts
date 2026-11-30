import { createHmac } from 'node:crypto'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import type { H3Event } from 'h3'
import { SIGNUP_LIMIT_PER_DAY, normalizeIpForLimit } from '#shared/signup-limit-core'

// Batas pendaftaran per IP disimpan di database (seru24_signup_ip_reserve), bukan di memori instance, supaya berlaku
// global di serverless. Yang tersimpan hanya HMAC IP (kunci diturunkan dari kunci transport server). OWASP ASVS V11.1.4, V8.3.4.

interface ReserveResult {
  ok: boolean
  code?: string
  id?: string
  retry_after_seconds?: number
}

const hashIp = (event: H3Event, ip: string): string => {
  const key = hkdf(sha256, transportKeys(event).secretKey, undefined, utf8ToBytes('seru24/v1/signup-ip'), 32)
  return createHmac('sha256', key).update(normalizeIpForLimit(ip)).digest('hex')
}

/**
 * Pesan satu slot pendaftaran untuk IP pemanggil; 429 bila sudah SIGNUP_LIMIT_PER_DAY kali dalam 24 jam terakhir.
 * Panggil release() bila pendaftaran gagal sebelum akun terbentuk, supaya percobaan yang ditolak tidak menghabiskan kuota.
 * IP tidak diketahui (tidak ada di header proxy) tidak bisa diatribusikan, jadi tidak dibatasi.
 */
export const reserveSignupSlot = async (event: H3Event): Promise<{ release: () => Promise<void> }> => {
  const ip = getRequestIP(event, { xForwardedFor: true })
  if (!ip) return { release: async () => undefined }

  let result: ReserveResult
  try {
    result = await fileRpc<ReserveResult>(event, 'seru24_signup_ip_reserve', {
      p_ip_hash: hashIp(event, ip),
      p_limit: SIGNUP_LIMIT_PER_DAY,
    })
  } catch (error) {
    // Hanya saat migrasi 20261130150000 belum dijalankan (fungsi belum ada): pendaftaran tidak ikut mati selama masa
    // peralihan. Galat lain (database mati, dsb.) tetap menolak pendaftaran.
    if (error instanceof Error && /PGRST202|Could not find the function/.test(error.message)) {
      console.warn('[signup-limit] seru24_signup_ip_reserve belum ada; batas pendaftaran per IP belum aktif')
      return { release: async () => undefined }
    }
    throw error
  }
  if (!result.ok) {
    if (result.code === 'limit') {
      setResponseHeader(event, 'retry-after', result.retry_after_seconds ?? 3600)
      throw createError({
        statusCode: 429,
        statusMessage: `Batas pendaftaran tercapai: maksimal ${SIGNUP_LIMIT_PER_DAY} akun per 24 jam dari jaringan yang sama. Coba lagi nanti.`,
      })
    }
    throw new Error(`seru24_signup_ip_reserve ditolak: ${result.code ?? 'tanpa kode'}`)
  }
  return {
    release: async () => {
      if (result.id) await fileRpc(event, 'seru24_signup_ip_release', { p_id: result.id }).catch(() => undefined)
    },
  }
}
