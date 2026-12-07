import { describe, expect, it, vi } from 'vitest'
import { createDeviceCore, DEVICES_UNAVAILABLE, deviceTitle, formatLastSeen } from '../../shared/device-core'

const now = new Date('2026-12-07T10:00:00Z')

describe('formatLastSeen', () => {
  it('menampilkan waktu relatif', () => {
    expect(formatLastSeen('2026-12-07T09:58:00Z', now)).toBe('Aktif sekarang')
    expect(formatLastSeen('2026-12-07T09:30:00Z', now)).toBe('30 menit lalu')
    expect(formatLastSeen('2026-12-07T07:00:00Z', now)).toBe('3 jam lalu')
    expect(formatLastSeen('2026-12-01T07:00:00Z', now)).toMatch(/2026/)
    expect(formatLastSeen('bukan tanggal', now)).toBe('')
  })
})

describe('deviceTitle', () => {
  it('pakai nama, atau label platform', () => {
    expect(deviceTitle({ name: ' Pixel 8 ', platform: 'android' })).toBe('Pixel 8')
    expect(deviceTitle({ name: null, platform: 'web' })).toBe('Browser')
  })
})

describe('createDeviceCore', () => {
  it('list: fungsi belum ada -> pesan belum tersedia', async () => {
    const core = createDeviceCore({ rpc: vi.fn().mockRejectedValue(new Error('PGRST202')), logoutOthers: vi.fn() })
    await expect(core.list()).rejects.toThrow(DEVICES_UNAVAILABLE)
  })

  it('revoke: kode gagal diterjemahkan', async () => {
    const core = createDeviceCore({ rpc: vi.fn().mockResolvedValue({ ok: false, code: 'current_device' }), logoutOthers: vi.fn() })
    await expect(core.revoke('d1')).rejects.toThrow('Keluar')
  })

  it('revokeOthers: cabut di database lalu cabut sesi auth', async () => {
    const rpc = vi.fn().mockResolvedValue(2)
    const logoutOthers = vi.fn().mockResolvedValue(undefined)
    const core = createDeviceCore({ rpc, logoutOthers })
    expect(await core.revokeOthers()).toBe(2)
    expect(rpc).toHaveBeenCalledWith('seru24_revoke_other_devices')
    expect(logoutOthers).toHaveBeenCalled()
  })
})
