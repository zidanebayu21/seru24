// Aturan batas pendaftaran per IP, dipakai server dan dites di sini (tanpa dependensi Nitro).

/** Maksimal akun baru per IP dalam jendela 24 jam bergulir. */
export const SIGNUP_LIMIT_PER_DAY = 3

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/

/**
 * Kunci pembatas untuk satu alamat IP. IPv4 apa adanya; IPv4-mapped IPv6 menjadi IPv4; IPv6 dikelompokkan per /64
 * (satu pelanggan biasanya memegang seluruh /64, jadi tanpa ini batasnya mudah dilewati dengan ganti alamat).
 */
export const normalizeIpForLimit = (raw: string): string => {
  const ip = raw.trim().toLowerCase().split('%')[0]!
  const mapped = IPV4_MAPPED.exec(ip)
  if (mapped) return mapped[1]!
  if (!ip.includes(':')) return ip

  const halves = ip.split('::')
  if (halves.length > 2) return ip
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves[1] ? halves[1].split(':') : []
  const groups = halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`
}
