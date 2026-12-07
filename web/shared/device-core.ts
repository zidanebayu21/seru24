// Halaman "Perangkat saya", bersama web dan mobile: daftar perangkat yang login, cabut satu perangkat, dan keluar dari
// semua perangkat lain. Perangkat yang dicabut ditolak server (seru24.device_ok) dan keluar otomatis saat dibuka lagi.
// Rujukan: OWASP ASVS 4.0.3 V3.3.4 (melihat dan mengakhiri sesi aktif), V3.3.1.

import { isMissingFunction } from './rpc-errors'

export type DevicePlatform = 'android' | 'ios' | 'web'

export interface DeviceRow {
  id: string
  platform: DevicePlatform
  name: string | null
  first_seen_at: string
  last_seen_at: string
  trusted: boolean
  /** Perangkat yang sedang dipakai. */
  current: boolean
}

interface RevokeResult {
  ok: boolean
  code?: string
}

export const DEVICE_ERRORS: Record<string, string> = {
  device_not_registered: 'Perangkat ini belum terdaftar. Buka ulang aplikasi.',
  not_found: 'Perangkat sudah dicabut atau tidak ditemukan.',
  current_device: 'Untuk perangkat ini, pakai menu Keluar.',
  rate_limited: 'Terlalu cepat. Tunggu sebentar.',
}

/** Pesan bila migrasi 20261207110000 belum dijalankan (fungsi RPC belum ada). */
export const DEVICES_UNAVAILABLE = 'Daftar perangkat belum tersedia. Coba lagi nanti.'

const PLATFORM_LABELS: Record<DevicePlatform, string> = { android: 'Android', ios: 'iPhone', web: 'Browser' }

export const deviceTitle = (device: Pick<DeviceRow, 'name' | 'platform'>) =>
  device.name?.trim() || PLATFORM_LABELS[device.platform] || 'Perangkat'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** "Aktif sekarang", "12 menit lalu", "3 jam lalu", atau tanggal ("5 Des 2026"). */
export const formatLastSeen = (iso: string, now: Date): string => {
  const diff = now.getTime() - new Date(iso).getTime()
  if (!Number.isFinite(diff)) return ''
  if (diff < 5 * MINUTE) return 'Aktif sekarang'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} menit lalu`
  if (diff < 24 * HOUR) return `${Math.floor(diff / HOUR)} jam lalu`
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
}

export interface DeviceDeps {
  rpc: <T = unknown>(fn: string, args?: Record<string, unknown>) => Promise<T>
  /** POST /api/auth/logout-others (terenkripsi transport) dengan access token perangkat ini. */
  logoutOthers: () => Promise<unknown>
}

export const createDeviceCore = (deps: DeviceDeps) => {
  const list = async (): Promise<DeviceRow[]> => {
    try {
      return (await deps.rpc<DeviceRow[]>('seru24_list_devices')) ?? []
    } catch (error) {
      throw isMissingFunction(error) ? new Error(DEVICES_UNAVAILABLE) : error
    }
  }

  const revoke = async (deviceId: string) => {
    const result = await deps.rpc<RevokeResult>('seru24_revoke_device', { p_device: deviceId })
    if (!result?.ok) throw new Error(DEVICE_ERRORS[result?.code ?? ''] ?? 'Gagal mencabut perangkat.')
  }

  /** Cabut semua perangkat lain di database, lalu cabut refresh token sesinya di Supabase Auth. */
  const revokeOthers = async (): Promise<number> => {
    const count = await deps.rpc<number>('seru24_revoke_other_devices')
    await deps.logoutOthers()
    return count ?? 0
  }

  return { list, revoke, revokeOthers }
}
