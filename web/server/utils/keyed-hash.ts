import { createHmac } from 'node:crypto'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import type { H3Event } from 'h3'

// HMAC-SHA256 dengan kunci turunan kunci transport server (HKDF, RFC 5869; HMAC, RFC 2104). Dipakai agar database
// hanya menyimpan sidik jari IP/identifier, bukan nilai aslinya (OWASP ASVS V8.3.4, UU 27/2022 PDP Pasal 16 ayat (2)).
const keys = new Map<string, Uint8Array>()

export const keyedHash = (event: H3Event, info: string, value: string): string => {
  let key = keys.get(info)
  if (!key) {
    key = hkdf(sha256, transportKeys(event).secretKey, undefined, utf8ToBytes(info), 32)
    keys.set(info, key)
  }
  return createHmac('sha256', key).update(value).digest('hex')
}
