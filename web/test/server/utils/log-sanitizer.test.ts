import { describe, expect, it } from 'vitest'
import { sanitizeLogText, sanitizeLogValue } from '../../../server/utils/log-sanitizer'

describe('log-sanitizer', () => {
  it('menyamarkan token, JWT, dan rahasia base64 secara penuh', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlX3RlcmxhbHVfcGFuamFuZw'
    expect(sanitizeLogText(`token ${jwt} habis`)).toBe('token [jwt] habis')
    expect(sanitizeLogText('Authorization: Bearer abc.DEF-123')).toBe('Authorization: Bearer [token]')
    expect(sanitizeLogText('kunci Qm9uZ2tvcjEyM0FCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFla=')).toBe('kunci [secret]')
  })

  it('menyamarkan email dan nomor HP sebagian (UU PDP)', () => {
    expect(sanitizeLogText('user budi.santoso@gmail.com gagal')).toBe('user b***@gmail.com gagal')
    expect(sanitizeLogText('hp 081234567890')).toBe('hp 0812****90')
    expect(sanitizeLogText('hp +6281234567890')).toBe('hp +62812****90')
  })

  it('membiarkan UUID, path stack, dan teks biasa', () => {
    const text = 'log 0b6f5c8e-2a7d-4c1e-9f3a-5d8b7e6a4c21 at /var/task/node_modules/h3/dist/index.mjs:12'
    expect(sanitizeLogText(text)).toBe(text)
  })

  it('mengganti nilai berkunci sensitif di context dan menelusuri objek bersarang', () => {
    expect(sanitizeLogValue({
      reason: 'email a@b.co ditolak',
      access_token: 'xyz',
      nested: { password: 'p', list: ['c@d.id'] },
      count: 3,
      empty: null,
    })).toEqual({
      reason: 'email a***@b.co ditolak',
      access_token: '[redacted]',
      nested: { password: '[redacted]', list: ['c***@d.id'] },
      count: 3,
      empty: null,
    })
    expect(sanitizeLogValue({ a: { b: { c: { d: { e: 1 } } } } })).toEqual({ a: { b: { c: { d: '[nested]' } } } })
  })
})
