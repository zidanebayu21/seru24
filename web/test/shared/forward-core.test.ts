import { describe, expect, it, vi } from 'vitest'
import {
  MAX_FORWARD_TARGETS,
  createForwarder,
  destinationsFrom,
  filterDestinations,
  forwardToAll,
  type Destination,
  type ForwardDeps,
} from '../../shared/forward-core'
import type { Conversation } from '../../shared/chat-core'
import type { FileMessageBody } from '../../shared/file-core'
import type { GroupSummary } from '../../shared/group-core'

const FILE: FileMessageBody = { id: 'f1', name: 'laporan.pdf', mime: 'application/pdf', size: 10, key: 'A'.repeat(43) + '=', iv: 'B'.repeat(16) }
const COPY: FileMessageBody = { ...FILE, id: 'f2' }

const direct: Destination = { kind: 'direct', conversationId: 'c-direct', peerId: 'bob', label: 'Bob' }
const group: Destination = { kind: 'group', conversationId: 'c-group', label: 'Tim Seru' }

const setup = (over: Partial<ForwardDeps> = {}) => {
  const rpc = vi.fn(async (_fn: string, _args?: Record<string, unknown>) => ({ ok: true, id: 'm1' })) as any
  const deps: ForwardDeps = {
    rpc,
    e2ee: {
      encryptText: vi.fn(async (c: string, p: string, t: string, refresh?: boolean) => ({ kind: 'direct-text', c, p, t, refresh: Boolean(refresh) })),
      encryptFile: vi.fn(async (c: string, p: string, f: FileMessageBody) => ({ kind: 'direct-file', c, p, f: f.id })),
    },
    groups: {
      getGroup: vi.fn(async () => ({ key_epoch: 3 })),
      encryptText: vi.fn(async (c: string, e: number, t: string) => ({ kind: 'group-text', c, e, t })),
      encryptFile: vi.fn(async (c: string, e: number, f: FileMessageBody) => ({ kind: 'group-file', c, e, f: f.id })),
    },
    copyFile: vi.fn(async () => COPY),
    deleteRemoteFile: vi.fn(async () => undefined),
    notifySent: vi.fn(),
    ...over,
  }
  return { deps, rpc, forwarder: createForwarder(deps) }
}

describe('createForwarder', () => {
  it('teks ke chat 1-ke-1: dienkripsi untuk lawan bicara, RPC seru24_send_message, push diberi tahu', async () => {
    const { forwarder, rpc, deps } = setup()
    expect((await forwarder.sendText(direct, '  halo  ')).ok).toBe(true)
    expect(rpc).toHaveBeenCalledWith('seru24_send_message', { kind: 'direct-text', c: 'c-direct', p: 'bob', t: 'halo', refresh: false })
    expect(deps.notifySent).toHaveBeenCalledWith('c-direct', 'm1')
  })

  it('teks ke grup: memakai epoch aktif, RPC seru24_send_group_message', async () => {
    const { forwarder, rpc } = setup()
    await forwarder.sendText(group, 'halo grup')
    expect(rpc).toHaveBeenCalledWith('seru24_send_group_message', { kind: 'group-text', c: 'c-group', e: 3, t: 'halo grup' })
  })

  it('stale_key / stale_epoch: kunci diperbarui lalu dicoba sekali lagi', async () => {
    const { forwarder, rpc, deps } = setup()
    rpc.mockResolvedValueOnce({ ok: false, code: 'stale_key' }).mockResolvedValueOnce({ ok: true, id: 'm2' })
    expect((await forwarder.sendText(direct, 'x')).ok).toBe(true)
    expect((deps.e2ee.encryptText as any).mock.calls.map((c: any[]) => c[3])).toEqual([false, true])
    expect(deps.notifySent).toHaveBeenCalledWith('c-direct', 'm2')
  })

  it('teks kosong ditolak tanpa memanggil server', async () => {
    const { forwarder, rpc } = setup()
    expect(await forwarder.sendText(direct, '   ')).toEqual({ ok: false, code: 'invalid_input' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('file: disalin ke tujuan lalu dikirim sebagai pesan file; gagal = salinan dihapus dari server', async () => {
    const { forwarder, rpc, deps } = setup()
    expect((await forwarder.sendFileCopy(group, FILE)).ok).toBe(true)
    expect(deps.copyFile).toHaveBeenCalledWith('c-group', FILE, undefined)
    expect(rpc).toHaveBeenCalledWith('seru24_send_group_message', { kind: 'group-file', c: 'c-group', e: 3, f: 'f2' })
    expect(deps.deleteRemoteFile).not.toHaveBeenCalled()

    rpc.mockResolvedValueOnce({ ok: false, code: 'rate_limited' })
    expect((await forwarder.sendFileCopy(direct, FILE)).ok).toBe(false)
    expect(deps.deleteRemoteFile).toHaveBeenCalledWith('f2')
  })

  it('file: RPC melempar error = salinan tetap dihapus dan error diteruskan', async () => {
    const { forwarder, rpc, deps } = setup()
    rpc.mockRejectedValueOnce(new Error('jaringan putus'))
    await expect(forwarder.sendFileCopy(direct, FILE)).rejects.toThrow('jaringan putus')
    expect(deps.deleteRemoteFile).toHaveBeenCalledWith('f2')
  })
})

describe('forwardToAll', () => {
  it('urut per tujuan; satu gagal tidak menghentikan yang lain; hasil memuat pesan per tujuan', async () => {
    const { forwarder, rpc } = setup()
    rpc.mockResolvedValueOnce({ ok: false, code: 'unavailable' }).mockResolvedValueOnce({ ok: true, id: 'm9' })
    const status: string[] = []
    const out = await forwardToAll(forwarder, [direct, group], { text: 'hai' }, (s) => status.push(s))
    expect(out.map((o) => [o.destination.label, o.ok, o.message])).toEqual([
      ['Bob', false, 'Pesan tidak dapat dikirim ke tujuan ini.'],
      ['Tim Seru', true, 'Terkirim'],
    ])
    expect(status).toEqual(['Mengirim ke Bob…', 'Mengirim ke Tim Seru…'])
  })

  it('dibatasi MAX_FORWARD_TARGETS tujuan', async () => {
    const { forwarder, rpc } = setup()
    const many = Array.from({ length: 9 }, (_, i): Destination => ({ kind: 'direct', conversationId: `c${i}`, peerId: `p${i}`, label: `U${i}` }))
    const out = await forwardToAll(forwarder, many, { text: 'hai' })
    expect(out).toHaveLength(MAX_FORWARD_TARGETS)
    expect(rpc).toHaveBeenCalledTimes(MAX_FORWARD_TARGETS)
  })
})

describe('daftar tujuan', () => {
  const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({
    id, status: 'accepted', requested_by: null, last_message_at: null, unread: 0, muted: false, archived: false, pinned: false,
    peer_id: `peer-${id}`, peer_username: `user_${id}`, peer_display_name: `Nama ${id}`, peer_blocked: false, ...over,
  })

  it('grup lebih dulu, chat dengan akun diblokir disembunyikan, label dari nama', () => {
    const list = destinationsFrom(
      [conv('a'), conv('b', { peer_blocked: true }), conv('c', { peer_display_name: '' })],
      [{ group: { id: 'g1' } as GroupSummary, name: 'Tim Seru' }],
    )
    expect(list.map((d) => d.label)).toEqual(['Tim Seru', 'Nama a', '@user_c'])
    expect(list[0]).toMatchObject({ kind: 'group', conversationId: 'g1' })
  })

  it('filterDestinations: sebagian kata, tanpa peduli huruf besar/kecil; kosong = semua', () => {
    const list: Destination[] = [direct, group]
    expect(filterDestinations(list, 'TIM')).toEqual([group])
    expect(filterDestinations(list, '  ')).toEqual(list)
    expect(filterDestinations(list, 'zzz')).toEqual([])
  })
})
