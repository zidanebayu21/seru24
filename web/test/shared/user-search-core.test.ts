import { describe, expect, it, vi } from 'vitest'
import { SUGGEST_LIMIT, createUserSuggest, normalizeUserQuery, withoutIds } from '../../shared/user-search-core'

const user = (n: number) => ({ id: `u${n}`, username: `user${n}`, display_name: `User ${n}` })

describe('normalizeUserQuery', () => {
  it('huruf kecil, tanpa @ di depan, tanpa spasi tepi, dipotong 30 karakter', () => {
    expect(normalizeUserQuery('  @Zidane_21 ')).toBe('zidane_21')
    expect(normalizeUserQuery('')).toBe('')
    expect(normalizeUserQuery('a'.repeat(40))).toHaveLength(30)
  })
})

describe('createUserSuggest', () => {
  it('memanggil seru24_suggest_users dengan kata kunci ternormalisasi dan batas 50', async () => {
    const rpc = vi.fn(async () => [user(1)]) as any
    const suggest = createUserSuggest(rpc)
    expect(await suggest.search('@Bay')).toEqual([user(1)])
    expect(rpc).toHaveBeenCalledWith('seru24_suggest_users', { p_query: 'bay', p_limit: SUGGEST_LIMIT })
  })

  it('kata kunci kosong tetap dicari (menampilkan semua), hasil dipotong 50 walau server mengirim lebih', async () => {
    const rpc = vi.fn(async () => Array.from({ length: 80 }, (_, i) => user(i))) as any
    const rows = await createUserSuggest(rpc).search('')
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_query: '' })
    expect(rows).toHaveLength(50)
  })

  it('jawaban lama yang tertimpa pencarian baru diabaikan (null), yang terbaru dipakai', async () => {
    let release!: (rows: unknown[]) => void
    const slow = new Promise<unknown[]>((resolve) => { release = resolve })
    const rpc = vi.fn()
      .mockImplementationOnce(() => slow)
      .mockImplementationOnce(async () => [user(2)]) as any
    const suggest = createUserSuggest(rpc)
    const first = suggest.search('a')
    const second = await suggest.search('ab')
    release([user(1)])
    expect(second).toEqual([user(2)])
    expect(await first).toBeNull()
  })

  it('fungsi saran belum ada di server: username utuh dicari persis, kata kunci parsial dan kosong tetap error', async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'seru24_suggest_users') throw new Error('Could not find the function')
      return [user(1)]
    }) as any
    const suggest = createUserSuggest(rpc)
    expect(await suggest.search('Zidane_21')).toEqual([user(1)])
    expect(rpc).toHaveBeenLastCalledWith('seru24_search_user', { p_username: 'zidane_21' })
    await expect(suggest.search('zi')).rejects.toThrow('Could not find')
    await expect(suggest.search('')).rejects.toThrow('Could not find')
  })

  it('cancel membuat jawaban yang sedang berjalan diabaikan', async () => {
    let release!: (rows: unknown[]) => void
    const slow = new Promise<unknown[]>((resolve) => { release = resolve })
    const suggest = createUserSuggest((() => slow) as any)
    const pending = suggest.search('a')
    suggest.cancel()
    release([user(1)])
    expect(await pending).toBeNull()
  })
})

describe('withoutIds', () => {
  it('menyembunyikan pengguna yang sudah dipilih', () => {
    expect(withoutIds([user(1), user(2), user(3)], ['u2'])).toEqual([user(1), user(3)])
  })
})
