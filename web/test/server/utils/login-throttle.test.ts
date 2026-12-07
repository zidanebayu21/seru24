import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockEvent } from '../../setup'

const fileRpc = vi.fn()
vi.mock('../../../server/utils/files', () => ({
  fileRpc: (...args: unknown[]) => fileRpc(...args),
  isMissingRpc: (error: unknown) => error instanceof Error && error.message.includes('PGRST202'),
}))

const { checkLoginThrottle, clearLoginFailures, recordLoginFailure, LOGIN_FAILURE_LIMIT } = await import(
  '../../../server/utils/login-throttle'
)

describe('login-throttle', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    fileRpc.mockReset()
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
  })

  it('mengirim hash akun (bukan email mentah) dan meloloskan akun yang tidak ditunda', async () => {
    fileRpc.mockResolvedValue({ blocked: false, failures: 2 })
    const result = await checkLoginThrottle(createMockEvent(), 'budi@mail.com')
    expect(result.failures).toBe(2)
    expect(result.key).toMatch(/^[0-9a-f]{64}$/)
    const [, fn, args] = fileRpc.mock.calls[0]!
    expect(fn).toBe('seru24_login_throttle_check')
    expect(args).toMatchObject({ p_key: result.key, p_limit: LOGIN_FAILURE_LIMIT })
    expect(JSON.stringify(args)).not.toContain('budi')
  })

  it('menolak 429 + Retry-After saat akun ditunda', async () => {
    fileRpc.mockResolvedValue({ blocked: true, failures: 100, retry_after_seconds: 120 })
    const event = createMockEvent()
    await expect(checkLoginThrottle(event, 'budi@mail.com')).rejects.toMatchObject({ statusCode: 429 })
    expect(event.node.res.getHeader('retry-after')).toBe(120)
  })

  it('tetap jalan sebelum migrasi dijalankan, tetapi galat lain diteruskan', async () => {
    fileRpc.mockRejectedValueOnce(new Error('PGRST202: Could not find the function'))
    await expect(checkLoginThrottle(createMockEvent(), 'a')).resolves.toMatchObject({ failures: 0 })
    fileRpc.mockRejectedValueOnce(new Error('database mati'))
    await expect(checkLoginThrottle(createMockEvent(), 'a')).rejects.toThrow('database mati')
  })

  it('mencatat kegagalan tanpa melempar, dan hanya mengosongkan hitungan bila ada kegagalan', async () => {
    const event = createMockEvent()
    fileRpc.mockRejectedValueOnce(new Error('x'))
    await expect(recordLoginFailure(event, { key: 'k', failures: 0 })).resolves.toBeUndefined()
    expect(fileRpc).toHaveBeenLastCalledWith(event, 'seru24_login_throttle_fail', expect.objectContaining({ p_key: 'k' }))

    fileRpc.mockClear()
    await clearLoginFailures(event, { key: 'k', failures: 0 })
    expect(fileRpc).not.toHaveBeenCalled()
    fileRpc.mockResolvedValue(null)
    await clearLoginFailures(event, { key: 'k', failures: 3 })
    expect(fileRpc).toHaveBeenCalledWith(event, 'seru24_login_throttle_clear', { p_key: 'k' })
  })
})
