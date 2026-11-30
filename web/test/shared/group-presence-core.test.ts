import { describe, expect, it } from 'vitest'
import { groupPresenceLabel } from '../../shared/group-presence-core'

const names: Record<string, string> = { a: 'Ani', b: 'Budi', c: 'Cici' }
const nameOf = (id: string) => names[id] ?? 'anggota'

describe('groupPresenceLabel', () => {
  it('mengetik didahulukan dari online', () => {
    expect(groupPresenceLabel({ onlineIds: ['a', 'b'], typingIds: ['a'] }, nameOf)).toBe('Ani mengetik…')
    expect(groupPresenceLabel({ onlineIds: ['a', 'b'], typingIds: ['a', 'b'] }, nameOf)).toBe('Ani dan Budi mengetik…')
    expect(groupPresenceLabel({ onlineIds: [], typingIds: ['a', 'b', 'c'] }, nameOf)).toBe('3 orang mengetik…')
  })

  it('tanpa yang mengetik: jumlah online, atau kosong', () => {
    expect(groupPresenceLabel({ onlineIds: ['a', 'b'], typingIds: [] }, nameOf)).toBe('2 online')
    expect(groupPresenceLabel({ onlineIds: [], typingIds: [] }, nameOf)).toBe('')
  })
})
