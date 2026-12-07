import { isIP } from 'node:net'
import type { H3Event } from 'h3'

// IP asli pengguna untuk batas laju, batas pendaftaran, dan log.
// x-forwarded-for hanya dipercaya sebanyak jumlah proxy tepercaya di depan server: tiap proxy menambahkan alamat
// pengirimnya di kanan, jadi alamat ke-N dari kanan adalah yang dilihat proxy terluar. Nilai di kirinya bisa diisi
// sembarang oleh klien. Vercel menulis ulang header ini (berisi IP klien saja), jadi bawaannya 1 di Vercel dan
// 0 (IP koneksi langsung) di tempat lain; atur NUXT_TRUSTED_PROXY_HOPS bila di belakang nginx/Cloudflare.
// Rujukan: OWASP ASVS V7.1.4, CWE-348, RFC 7239 §7.4.

/** -1 = otomatis (1 di Vercel, 0 di tempat lain). */
export const trustedProxyHops = (configured: unknown, onVercel: boolean): number => {
  const hops = Number(configured)
  if (Number.isInteger(hops) && hops >= 0) return Math.min(hops, 10)
  return onVercel ? 1 : 0
}

/** Pilih IP dari daftar x-forwarded-for sesuai jumlah proxy tepercaya; IP tidak valid diabaikan. */
export const resolveClientIp = (
  forwardedFor: string | undefined,
  socketIp: string | undefined,
  hops: number,
): string | undefined => {
  const socket = socketIp && isIP(socketIp) ? socketIp : undefined
  if (hops <= 0 || !forwardedFor) return socket
  const chain = forwardedFor.split(',').map((part) => part.trim()).filter(Boolean)
  const candidate = chain[Math.max(0, chain.length - hops)]
  return candidate && isIP(candidate) ? candidate : socket
}

/**
 * IP klien untuk permintaan ini; disimpan di event.context.clientAddress sehingga getRequestIP (h3, nuxt-security)
 * ikut memakai nilai yang sama.
 */
export const clientIp = (event: H3Event): string | undefined => {
  const cached = event.context.clientAddress as string | undefined
  if (cached) return cached
  const hops = trustedProxyHops(useRuntimeConfig(event).trustedProxyHops, process.env.VERCEL === '1')
  const ip = resolveClientIp(getRequestHeader(event, 'x-forwarded-for'), event.node.req.socket?.remoteAddress, hops)
  if (ip) event.context.clientAddress = ip
  return ip
}
