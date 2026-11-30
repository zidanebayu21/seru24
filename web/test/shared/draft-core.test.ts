import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDraftKeeper, draftKey, type DraftStore } from '../../shared/draft-core'

const memoryStore = () => {
  const data = new Map<string, string>()
  const store: DraftStore = {
    get: (name) => data.get(name) ?? null,
    set: (name, value) => void (value ? data.set(name, value) : data.delete(name)),
  }
  return { data, store }
}

describe('createDraftKeeper', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('menyimpan draf setelah berhenti mengetik, bukan di tiap ketukan', async () => {
    const { data, store } = memoryStore()
    const keeper = createDraftKeeper(store, 'c1', 400)
    keeper.save('ha')
    keeper.save('halo')
    expect(data.size).toBe(0)
    await vi.advanceTimersByTimeAsync(400)
    expect(data.get(draftKey('c1'))).toBe('halo')
  })

  it('flush menyimpan ketikan terakhir saat layar ditutup', async () => {
    const { data, store } = memoryStore()
    const keeper = createDraftKeeper(store, 'c1')
    keeper.save('belum jadi')
    await keeper.flush()
    expect(data.get(draftKey('c1'))).toBe('belum jadi')
  })

  it('draf dipisah per percakapan dan dibaca kembali', async () => {
    const { store } = memoryStore()
    const a = createDraftKeeper(store, 'a')
    a.save('untuk A')
    await a.flush()
    expect(await createDraftKeeper(store, 'a').load()).toBe('untuk A')
    expect(await createDraftKeeper(store, 'b').load()).toBe('')
  })

  it('teks kosong (setelah terkirim) menghapus draf', async () => {
    const { data, store } = memoryStore()
    const keeper = createDraftKeeper(store, 'c1')
    keeper.save('akan dikirim')
    await keeper.flush()
    keeper.save('')
    await keeper.flush()
    expect(data.size).toBe(0)
  })

  it('penyimpanan yang error tidak melempar', async () => {
    const keeper = createDraftKeeper(
      { get: () => { throw new Error('rusak') }, set: () => { throw new Error('rusak') } },
      'c1',
    )
    keeper.save('x')
    await expect(keeper.flush()).resolves.toBeUndefined()
    await expect(keeper.load()).resolves.toBe('')
  })
})
