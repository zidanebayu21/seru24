import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cachedDatabaseAnswers,
  clearDatabaseCheckCache,
  DB_CHECK_CACHE_MS,
  databaseAnswers,
} from '../../../server/utils/health'

const clientReturning = (result: () => PromiseLike<{ error: unknown }>) => ({
  auth: { admin: { listUsers: vi.fn(result) } },
})

describe('health: pemeriksaan database', () => {
  afterEach(() => {
    clearDatabaseCheckCache()
    vi.useRealTimers()
  })

  it('true bila database menjawab tanpa error', async () => {
    const client = clientReturning(() => Promise.resolve({ error: null }))
    await expect(databaseAnswers(client)).resolves.toBe(true)
    expect(client.auth.admin.listUsers).toHaveBeenCalledWith({ page: 1, perPage: 1 })
  })

  it('false bila database menjawab dengan error atau melempar', async () => {
    await expect(databaseAnswers(clientReturning(() => Promise.resolve({ error: new Error('db down') })))).resolves.toBe(false)
    await expect(databaseAnswers(clientReturning(() => Promise.reject(new Error('putus'))))).resolves.toBe(false)
  })

  it('false bila database tidak menjawab dalam batas waktu (hang)', async () => {
    vi.useFakeTimers()
    const hang = clientReturning(() => new Promise(() => {}))
    const result = databaseAnswers(hang, 5000)
    await vi.advanceTimersByTimeAsync(5000)
    await expect(result).resolves.toBe(false)
  })

  it('memakai ulang hasil selama masa cache, lalu memeriksa lagi setelahnya', async () => {
    const client = clientReturning(() => Promise.resolve({ error: null }))
    await expect(cachedDatabaseAnswers(client, 1_000)).resolves.toBe(true)
    await expect(cachedDatabaseAnswers(client, 1_000 + DB_CHECK_CACHE_MS - 1)).resolves.toBe(true)
    expect(client.auth.admin.listUsers).toHaveBeenCalledTimes(1)

    const down = clientReturning(() => Promise.resolve({ error: new Error('db down') }))
    await expect(cachedDatabaseAnswers(down, 1_000 + DB_CHECK_CACHE_MS)).resolves.toBe(false)
    expect(down.auth.admin.listUsers).toHaveBeenCalledTimes(1)
  })
})
