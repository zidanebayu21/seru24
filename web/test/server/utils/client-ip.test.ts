import { afterEach, describe, expect, it, vi } from 'vitest'
import { clientIp, resolveClientIp, trustedProxyHops } from '../../../server/utils/client-ip'
import { createMockEvent } from '../../setup'

describe('client-ip', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('trustedProxyHops: otomatis 1 di Vercel, 0 di tempat lain; nilai eksplisit dipakai (maks 10)', () => {
    expect(trustedProxyHops(-1, true)).toBe(1)
    expect(trustedProxyHops(undefined, false)).toBe(0)
    expect(trustedProxyHops('2', false)).toBe(2)
    expect(trustedProxyHops(0, true)).toBe(0)
    expect(trustedProxyHops(99, false)).toBe(10)
  })

  it('tanpa proxy tepercaya, x-forwarded-for palsu diabaikan (CWE-348)', () => {
    expect(resolveClientIp('1.2.3.4', '10.0.0.5', 0)).toBe('10.0.0.5')
  })

  it('memilih alamat ke-N dari kanan sesuai jumlah proxy tepercaya', () => {
    // klien menyisipkan "6.6.6.6"; proxy menambahkan IP asli 203.0.113.9
    expect(resolveClientIp('6.6.6.6, 203.0.113.9', '10.0.0.5', 1)).toBe('203.0.113.9')
    expect(resolveClientIp('6.6.6.6, 203.0.113.9, 172.16.0.1', '10.0.0.5', 2)).toBe('203.0.113.9')
    expect(resolveClientIp('2001:db8::1', undefined, 1)).toBe('2001:db8::1')
  })

  it('nilai bukan IP jatuh ke IP koneksi', () => {
    expect(resolveClientIp('<script>', '10.0.0.5', 1)).toBe('10.0.0.5')
    expect(resolveClientIp(undefined, 'bukan-ip', 1)).toBeUndefined()
  })

  it('clientIp memakai VERCEL dan menyimpan hasil di event.context.clientAddress', () => {
    vi.stubEnv('VERCEL', '1')
    const event = createMockEvent({ 'x-forwarded-for': '198.51.100.7' })
    expect(clientIp(event)).toBe('198.51.100.7')
    expect(event.context.clientAddress).toBe('198.51.100.7')

    vi.stubEnv('VERCEL', '')
    const local = createMockEvent({ 'x-forwarded-for': '198.51.100.7' })
    expect(clientIp(local)).toBe('127.0.0.1')
  })
})
