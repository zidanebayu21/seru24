import { describe, expect, it } from 'vitest'
import { SIGNUP_LIMIT_PER_DAY, normalizeIpForLimit } from '../../shared/signup-limit-core'

describe('normalizeIpForLimit', () => {
  it('batas 3 akun per hari', () => {
    expect(SIGNUP_LIMIT_PER_DAY).toBe(3)
  })

  it('IPv4 apa adanya, IPv4-mapped IPv6 menjadi IPv4', () => {
    expect(normalizeIpForLimit('203.0.113.7')).toBe('203.0.113.7')
    expect(normalizeIpForLimit('::ffff:203.0.113.7')).toBe('203.0.113.7')
  })

  it('IPv6 dikelompokkan per /64: alamat lain di blok yang sama punya kunci sama', () => {
    const a = normalizeIpForLimit('2001:db8:abcd:12::1')
    expect(a).toBe('2001:0db8:abcd:0012::/64')
    expect(normalizeIpForLimit('2001:DB8:ABCD:12:ffff:ffff:ffff:ffff')).toBe(a)
    expect(normalizeIpForLimit('2001:db8:abcd:13::1')).not.toBe(a)
  })

  it('bentuk singkat dan zona diperluas dengan benar', () => {
    expect(normalizeIpForLimit('::1')).toBe('0000:0000:0000:0000::/64')
    expect(normalizeIpForLimit('fe80::1%eth0')).toBe('fe80:0000:0000:0000::/64')
  })

  it('bentuk tak dikenal dikembalikan apa adanya, bukan dipaksa jadi satu kunci bersama', () => {
    expect(normalizeIpForLimit('bukan-ip:xyz')).toBe('bukan-ip:xyz')
    expect(normalizeIpForLimit('1:2:3::4::5')).toBe('1:2:3::4::5')
  })
})
