import { describe, expect, it, vi } from 'vitest'
import { OUTBOUND_TIMEOUT_MS } from '../../../server/utils/fetch-timeout'
import {
  defineLoggedHandler,
  LOG_WRITE_TIMEOUT_MS,
  logAuthEvent,
  logAuthSuccess,
} from '../../../server/utils/logger'
import { createMockEvent } from '../../setup'

describe('server logger utils', () => {
  it('mencatat event autentikasi (logAuthEvent, logAuthSuccess)', () => {
    const event = createMockEvent()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    logAuthEvent(event, 'info', 'login_attempt', 'Mencoba login', 200, 'u-1')
    expect(warnSpy).toHaveBeenCalled()

    logAuthSuccess(event, 'login_success', 'u-1', 'Login berhasil')
    expect(warnSpy).toHaveBeenCalledTimes(2)

    warnSpy.mockRestore()
  })

  it('menulis ke system_logs dengan batas waktu agar database yang hang tidak menahan respons', async () => {
    const abortSignal = vi.fn().mockResolvedValue({ error: null })
    const rpc = vi.fn(() => ({ abortSignal }))
    vi.stubGlobal('serviceClient', () => ({ rpc }))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await logAuthEvent(createMockEvent(), 'info', 'login_attempt', 'Mencoba login', 200)

    expect(rpc).toHaveBeenCalledWith('seru24_server_log', expect.objectContaining({ p_event: 'login_attempt' }))
    expect(abortSignal).toHaveBeenCalledTimes(1)
    expect(abortSignal.mock.calls[0]![0]).toBeInstanceOf(AbortSignal)
    expect(LOG_WRITE_TIMEOUT_MS).toBeLessThan(OUTBOUND_TIMEOUT_MS)

    warnSpy.mockRestore()
    vi.stubGlobal('serviceClient', () => null)
  })

  it('tetap selesai dan mencatat ke console saat penulisan system_logs gagal atau waktu habis', async () => {
    const abortSignal = vi.fn().mockRejectedValue(new Error('timeout'))
    vi.stubGlobal('serviceClient', () => ({ rpc: () => ({ abortSignal }) }))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(logAuthEvent(createMockEvent(), 'warning', 'login_failed', 'Gagal', 401)).resolves.toBeUndefined()

    expect(warnSpy).toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('gagal menulis system_logs: timeout'))

    warnSpy.mockRestore()
    errorSpy.mockRestore()
    vi.stubGlobal('serviceClient', () => null)
  })

  it('membungkus event handler dengan defineLoggedHandler', async () => {
    const ev = createMockEvent()

    const okHandler = defineLoggedHandler(async () => ({ result: 'ok' }), { rateLimited: false })
    const res = await okHandler(ev)
    expect(res).toEqual({ result: 'ok' })

    const fail400 = defineLoggedHandler(async () => {
      throw (globalThis as any).createError({ statusCode: 400, statusMessage: 'Bad input' })
    }, { rateLimited: false })

    await expect(fail400(ev)).rejects.toThrow()

    const fail500 = defineLoggedHandler(async () => {
      throw new Error('Database crash')
    }, { rateLimited: false })

    await expect(fail500(ev)).rejects.toThrow()
  })
})
