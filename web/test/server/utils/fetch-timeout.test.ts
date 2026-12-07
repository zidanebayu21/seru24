import { afterEach, describe, expect, it, vi } from 'vitest'
import { timedFetch } from '../../../server/utils/fetch-timeout'

describe('fetch-timeout', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('memasang AbortSignal pada setiap panggilan', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    await timedFetch(1000)('https://example.com', { method: 'POST' })
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect(init.method).toBe('POST')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('membatalkan panggilan yang melewati batas waktu', async () => {
    vi.stubGlobal('fetch', (_input: unknown, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason))))
    await expect(timedFetch(20)('https://example.com')).rejects.toThrow()
  })

  it('tetap menghormati signal milik pemanggil', async () => {
    vi.stubGlobal('fetch', (_input: unknown, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('dibatalkan')))))
    const controller = new AbortController()
    const pending = timedFetch(10_000)('https://example.com', { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow('dibatalkan')
  })
})
