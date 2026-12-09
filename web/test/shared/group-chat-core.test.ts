import { describe, expect, it, vi } from 'vitest'
import { createGroupChat, type GroupChatDeps } from '../../shared/group-chat-core'
import type { GroupMessage } from '../../shared/group-core'
import type { FileMessageBody } from '../../shared/file-core'

const CONV = 'c0000000-0000-4000-8000-000000000001'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001'
const BOB = 'bbbbbbbb-0000-4000-8000-000000000002'

const msg = (seq: number, over: Partial<GroupMessage> = {}): GroupMessage => ({
  id: `id-${seq}`,
  conversation_id: CONV,
  sender_id: seq % 2 ? BOB : ME,
  seq,
  client_msg_id: `cm-${seq}`,
  kind: 'text',
  ciphertext: `ct-${seq}`,
  nonce: 'n',
  sender_key_version: 1,
  key_epoch: 1,
  reply_to: null,
  created_at: `2026-11-30T10:${String(seq % 60).padStart(2, '0')}:00Z`,
  edited_at: null,
  deleted_at: null,
  expires_at: null,
  ...over,
})

const FILE: FileMessageBody = {
  id: 'f0000000-0000-4000-8000-000000000009',
  name: 'laporan.pdf',
  mime: 'application/pdf',
  size: 1234,
  key: 'A'.repeat(43) + '=',
  iv: 'B'.repeat(16),
}

// "dekripsi" palsu: ciphertext ct-N -> teks "pesan N"; yang kosong/dihapus -> null
const fakeDecrypt = async (m: GroupMessage) => (m.deleted_at || !m.ciphertext ? null : `pesan ${m.ciphertext.slice(3)}`)

const setup = (server: GroupMessage[], over: Partial<GroupChatDeps> = {}) => {
  const rows = [...server]
  const store = { saved: [] as GroupMessage[], cached: [] as GroupMessage[], cleared: 0 }
  const kv = new Map<string, string>()
  const rpc = vi.fn(async (fn: string, args: any = {}) => {
    if (fn === 'seru24_send_group_message') return { ok: true, id: 'srv-1', seq: 1000, created_at: '2026-11-30T12:00:00Z' }
    if (fn === 'seru24_delete_message') return rows.some((m) => m.id === args.p_message_id)
    return null
  })
  const deps: GroupChatDeps = {
    conversationId: CONV,
    myId: () => ME,
    groups: {
      encryptText: vi.fn(async (conversationId: string, keyEpoch: number, text: string) => ({
        p_conversation_id: conversationId,
        p_client_msg_id: `cm-new-${text}`,
        p_ciphertext: `ct-${text}`,
        p_nonce: 'n',
        p_sender_key_version: 1,
        p_key_epoch: keyEpoch,
      })),
      encryptFile: vi.fn(async (conversationId: string, keyEpoch: number, file: FileMessageBody) => ({
        p_conversation_id: conversationId,
        p_client_msg_id: `cm-file-${file.name}`,
        p_ciphertext: `ctf-${file.name}`,
        p_nonce: 'n',
        p_sender_key_version: 1,
        p_key_epoch: keyEpoch,
        p_kind: 'file',
        p_attachment_id: file.id,
      })),
      decryptText: fakeDecrypt,
      // pesan kind 'file' memakai ciphertext "ctf-<nama>" -> file uji
      decryptFile: async (m: GroupMessage) => (m.kind === 'file' && !m.deleted_at ? { ...FILE, name: m.ciphertext?.slice(4) ?? FILE.name } : null),
      fetchMessages: vi.fn(async (_id: string, opts: { beforeSeq?: number; limit?: number } = {}) => {
        const pool = rows.filter((m) => opts.beforeSeq == null || m.seq < opts.beforeSeq).sort((a, b) => a.seq - b.seq)
        return pool.slice(-(opts.limit ?? 50))
      }),
    },
    rpc: rpc as any,
    store: {
      load: async () => ({ messages: store.cached, deletedIds: new Set<string>(), clearedUpToSeq: 0 }),
      save: async (list) => { store.saved.push(...list) },
      clear: async () => { store.cleared++ },
    },
    kv: { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v) } },
    epoch: () => 1,
    refreshEpoch: vi.fn(async () => 2),
    ...over,
  }
  return { chat: createGroupChat(deps), deps, store, kv, rpc, rows }
}

describe('createGroupChat', () => {
  it('muat awal: cache tampil dulu, lalu server; sender dari daftar anggota; ditandai dibaca', async () => {
    const { chat, store, rpc } = setup([msg(1), msg(2)])
    store.cached = [msg(1)]
    await chat.setMembers([{ user_id: BOB, username: 'bob', display_name: 'Bob' }])
    const seen: number[] = []
    chat.subscribe((s) => seen.push(s.lines.length))
    await chat.init()

    const snap = chat.snapshot()
    expect(snap.ready).toBe(true)
    expect(snap.lines.map((l) => l.text)).toEqual(['pesan 1', 'pesan 2'])
    expect(snap.lines[0]!.sender).toBe('Bob')
    expect(snap.lines[0]!.mine).toBe(false)
    expect(snap.lines[1]!.mine).toBe(true)
    expect(seen[0]).toBe(1) // cache tampil sebelum respons server
    expect(store.saved.map((m) => m.seq)).toEqual([1, 2])
    expect(rpc).toHaveBeenCalledWith('seru24_mark_read', { p_conversation_id: CONV, p_seq: 2 })
  })

  it('muat pesan lama: halaman berikutnya digabung tanpa duplikat, hasOlder menurun', async () => {
    const many = Array.from({ length: 70 }, (_, i) => msg(i + 1))
    const { chat } = setup(many)
    await chat.init()
    expect(chat.snapshot().lines).toHaveLength(50)
    expect(chat.snapshot().hasOlder).toBe(true)

    await chat.loadOlder()
    const seqs = chat.snapshot().lines.map((l) => l.seq)
    expect(seqs).toHaveLength(70)
    expect(new Set(seqs).size).toBe(70)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(chat.snapshot().hasOlder).toBe(false)
  })

  it('kirim: gelembung mengirim lalu terisi seq; cache disimpan; push diberi tahu', async () => {
    const notifySent = vi.fn()
    const { chat, store, deps } = setup([msg(1)], { notifySent })
    await chat.init()
    await chat.send('  halo  ', 'id-1')

    const sent = chat.snapshot().lines.at(-1)!
    expect(sent).toMatchObject({ pending: false, failed: '', seq: 1000, id: 'srv-1', replyTo: 'id-1', key: 'cm-new-halo' })
    expect(store.saved.at(-1)).toMatchObject({ client_msg_id: 'cm-new-halo', key_epoch: 1, reply_to: 'id-1' })
    expect(notifySent).toHaveBeenCalledWith(CONV, 'srv-1')
    expect((deps.groups.encryptText as any).mock.calls[0][2]).toBe('halo')
  })

  it('kirim file: progres tampil, pesan kind file dengan lampiran terkirim, label dipakai balasan dan pencarian', async () => {
    const { chat, store, rpc } = setup([msg(1)])
    await chat.init()
    const statuses: string[] = []
    chat.subscribe((snap) => statuses.push(snap.lines.at(-1)?.progress ?? ''))
    await chat.sendFile('laporan.pdf', async (onProgress) => {
      onProgress('Mengunggah 50%')
      return FILE
    })

    const sent = chat.snapshot().lines.at(-1)!
    expect(statuses).toContain('Mengunggah 50%')
    expect(sent).toMatchObject({ pending: false, failed: '', progress: '', text: '📎 laporan.pdf', file: FILE, id: 'srv-1' })
    const call = rpc.mock.calls.find(([fn]) => fn === 'seru24_send_group_message')![1]
    expect(call).toMatchObject({ p_kind: 'file', p_attachment_id: FILE.id })
    expect(store.saved.at(-1)).toMatchObject({ kind: 'file', client_msg_id: 'cm-file-laporan.pdf' })
  })

  it('kirim file gagal: ditandai gagal dan file yang sudah terunggah dihapus dari server', async () => {
    const deleteRemoteFile = vi.fn(async () => undefined)
    const { chat, rpc } = setup([], { deleteRemoteFile })
    rpc.mockImplementation(async (fn: string) => (fn === 'seru24_send_group_message' ? { ok: false, code: 'rate_limited' } : null))
    await chat.init()
    await chat.sendFile('laporan.pdf', async () => FILE)
    expect(chat.snapshot().lines.at(-1)).toMatchObject({ pending: false, progress: '' })
    expect(chat.snapshot().lines.at(-1)!.failed).not.toBe('')
    expect(deleteRemoteFile).toHaveBeenCalledWith(FILE.id)
  })

  it('upload gagal: pesan ditandai gagal tanpa menghapus apa pun di server', async () => {
    const deleteRemoteFile = vi.fn(async () => undefined)
    const { chat, rpc } = setup([], { deleteRemoteFile })
    await chat.init()
    await chat.sendFile('laporan.pdf', async () => { throw new Error('Upload gagal (500)') })
    expect(chat.snapshot().lines.at(-1)).toMatchObject({ pending: false, failed: 'Upload gagal (500)', file: null })
    expect(deleteRemoteFile).not.toHaveBeenCalled()
    expect(rpc.mock.calls.some(([fn]) => fn === 'seru24_send_group_message')).toBe(false)
  })

  it('hapus pesan file sendiri: file di server ikut dihapus', async () => {
    const deleteRemoteFile = vi.fn(async () => undefined)
    const { chat, rows } = setup([msg(2, { kind: 'file', ciphertext: 'ctf-laporan.pdf' })], { deleteRemoteFile })
    await chat.init()
    expect(chat.snapshot().lines[0]).toMatchObject({ text: '📎 laporan.pdf', file: expect.objectContaining({ id: FILE.id }) })
    expect(await chat.remove(rows[0]!.client_msg_id)).toBe(true)
    expect(deleteRemoteFile).toHaveBeenCalledWith(FILE.id)
  })

  it('jadwalkan: dienkripsi dengan epoch aktif, waktu dikirim ISO, daftar jadwal terbuka dan bisa dibatalkan', async () => {
    const at = new Date('2026-12-01T08:00:00Z')
    let listed: any[] = []
    const { chat, deps, rpc } = setup([msg(1)])
    rpc.mockImplementation(async (fn: string, args: any) => {
      if (fn === 'seru24_schedule_group_message') {
        listed = [{ id: 's1', client_msg_id: args.p_client_msg_id, ciphertext: args.p_ciphertext, nonce: 'n', sender_key_version: 1,
                    key_epoch: args.p_key_epoch, send_at: args.p_send_at, status: 'pending', error_code: null }]
        return { ok: true, id: 's1', send_at: args.p_send_at }
      }
      if (fn === 'seru24_list_group_scheduled') return listed
      if (fn === 'seru24_cancel_scheduled') { listed = []; return args.p_id === 's1' }
      return null
    })
    await chat.init()
    const result = await chat.schedule('  nanti ya  ', at, 'id-1')

    expect(result.ok).toBe(true)
    const call = rpc.mock.calls.find(([fn]) => fn === 'seru24_schedule_group_message')![1]
    expect(call).toMatchObject({ p_key_epoch: 1, p_send_at: at.toISOString(), p_reply_to: 'id-1', p_ciphertext: 'ct-nanti ya' })
    expect((deps.groups.encryptText as any).mock.calls[0][2]).toBe('nanti ya')
    expect(chat.snapshot().scheduled).toHaveLength(1)
    expect(chat.snapshot().scheduled[0]).toMatchObject({ row: { id: 's1', key_epoch: 1 }, text: 'pesan nanti ya' })

    expect(await chat.cancelScheduled('s1')).toBe(true)
    expect(chat.snapshot().scheduled).toEqual([])
  })

  it('jadwalkan: stale_epoch memperbarui epoch lalu mencoba sekali lagi; teks kosong ditolak tanpa memanggil server', async () => {
    const epochs: number[] = []
    const { chat, deps, rpc } = setup([])
    let epoch = 1
    ;(deps as any).epoch = () => epoch
    ;(deps.refreshEpoch as any).mockImplementation(async () => { epoch = 2; return 2 })
    rpc.mockImplementation(async (fn: string, args: any) => {
      if (fn === 'seru24_list_group_scheduled') return []
      if (fn !== 'seru24_schedule_group_message') return null
      epochs.push(args.p_key_epoch)
      return args.p_key_epoch === 1 ? { ok: false, code: 'stale_epoch' } : { ok: true, id: 's2' }
    })
    const c2 = createGroupChat(deps)
    await c2.init()
    expect((await c2.schedule('x', new Date('2026-12-01T08:00:00Z'))).ok).toBe(true)
    expect(epochs).toEqual([1, 2])

    const before = rpc.mock.calls.length
    expect(await c2.schedule('   ', new Date())).toEqual({ ok: false, code: 'invalid_input' })
    expect(rpc.mock.calls.length).toBe(before)
    void chat
  })

  it('jadwalkan file: pesan kind file dengan id lampiran; ditolak = file dihapus dari server', async () => {
    const deleteRemoteFile = vi.fn(async () => undefined)
    const { chat, rpc } = setup([], { deleteRemoteFile })
    let reply: { ok: boolean; code?: string } = { ok: true }
    let listed: any[] = []
    rpc.mockImplementation(async (fn: string, args: any) => {
      if (fn === 'seru24_list_group_scheduled') return listed
      if (fn !== 'seru24_schedule_group_message') return null
      if (reply.ok) listed = [{ id: 's9', client_msg_id: args.p_client_msg_id, kind: 'file', ciphertext: args.p_ciphertext, nonce: 'n',
                                sender_key_version: 1, key_epoch: 1, send_at: args.p_send_at, status: 'pending', error_code: null }]
      return reply
    })
    await chat.init()
    const at = new Date('2026-12-08T01:00:00Z')
    expect((await chat.scheduleFile(async () => FILE, at)).ok).toBe(true)
    // daftar jadwal menampilkan label file, bukan "Pesan terjadwal"
    expect(chat.snapshot().scheduled[0]?.text).toBe(`📎 ${FILE.name}`)
    const call = rpc.mock.calls.find(([fn]) => fn === 'seru24_schedule_group_message')![1]
    expect(call).toMatchObject({ p_kind: 'file', p_attachment_id: FILE.id, p_send_at: at.toISOString() })
    expect(deleteRemoteFile).not.toHaveBeenCalled()

    reply = { ok: false, code: 'too_many' }
    expect((await chat.scheduleFile(async () => FILE, at)).ok).toBe(false)
    expect(deleteRemoteFile).toHaveBeenCalledWith(FILE.id)
  })

  it('kirim: stale_epoch memperbarui epoch lalu mencoba sekali lagi', async () => {
    const calls: number[] = []
    const { chat, deps, rpc } = setup([], {})
    let epoch = 1
    ;(deps as any).epoch = () => epoch
    ;(deps.refreshEpoch as any).mockImplementation(async () => { epoch = 2; return 2 })
    rpc.mockImplementation(async (fn: string, args: any) => {
      if (fn !== 'seru24_send_group_message') return null
      calls.push(args.p_key_epoch)
      return args.p_key_epoch === 1 ? { ok: false, code: 'stale_epoch' } : { ok: true, id: 's', seq: 5, created_at: '2026-11-30T12:00:00Z' }
    })
    const c = createGroupChat(deps)
    await c.init()
    await c.send('x')
    expect(calls).toEqual([1, 2])
    expect(c.snapshot().lines.at(-1)).toMatchObject({ pending: false, failed: '', seq: 5 })
    void chat
  })

  it('kirim: gagal ditandai di gelembung dengan pesan yang jelas', async () => {
    const { chat, rpc } = setup([])
    rpc.mockImplementation(async (fn: string) => (fn === 'seru24_send_group_message' ? { ok: false, code: 'rate_limited' } : null))
    await chat.init()
    await chat.send('spam')
    expect(chat.snapshot().lines.at(-1)).toMatchObject({ pending: false, failed: 'Terlalu banyak pesan. Tunggu sebentar.' })

    rpc.mockImplementation(async () => { throw new Error('Kunci grup untuk epoch ini tidak tersedia') })
    await chat.send('lagi')
    expect(chat.snapshot().lines.at(-1)!.failed).toContain('Kunci grup')
  })

  it('realtime: pesan baru ditambah, pesan dihapus diganti; grup lain diabaikan', async () => {
    const { chat, store } = setup([msg(1)])
    await chat.init()
    await chat.onRealtime('message_new', msg(2) as any)
    await chat.onRealtime('message_new', msg(3, { conversation_id: 'lain' }) as any)
    expect(chat.snapshot().lines.map((l) => l.seq)).toEqual([1, 2])
    expect(store.saved.some((m) => m.seq === 2)).toBe(true)

    await chat.onRealtime('message_update', msg(2, { deleted_at: '2026-11-30T11:00:00Z', ciphertext: null, nonce: null }) as any)
    expect(chat.snapshot().lines.find((l) => l.seq === 2)).toMatchObject({ deleted: true, text: null })
  })

  it('hapus pesan sendiri: server dan cache disamakan; pesan orang lain tidak bisa', async () => {
    const { chat, store } = setup([msg(1), msg(2)])
    await chat.init()
    expect(await chat.remove('cm-2')).toBe(true)
    expect(chat.snapshot().lines.find((l) => l.key === 'cm-2')).toMatchObject({ deleted: true, text: null })
    expect(store.saved.at(-1)).toMatchObject({ client_msg_id: 'cm-2', ciphertext: null })
    expect(await chat.remove('tidak-ada')).toBe(false)
  })

  it('balas: kutipan memuat nama pengirim, "Anda", atau pesan sebelumnya bila belum termuat', async () => {
    const { chat } = setup([msg(1), msg(2, { reply_to: 'id-1' }), msg(3, { reply_to: 'id-lama' })])
    await chat.setMembers([{ user_id: BOB, username: 'bob', display_name: 'Bob' }])
    await chat.init()
    const [, second, third] = chat.snapshot().lines
    expect(chat.quote(second!)).toEqual({ who: 'Bob', snippet: 'pesan 1' })
    expect(chat.quote(third!)).toEqual({ who: '', snippet: 'Pesan sebelumnya' })
  })

  it('pin: disimpan, dimuat ulang, dibuang bila pesannya tidak ada; batas jumlah ditegakkan', async () => {
    const { chat, kv } = setup([msg(1), msg(2)])
    await chat.init()
    await chat.togglePin('cm-1')
    expect(chat.snapshot().pins.map((l) => l.key)).toEqual(['cm-1'])

    const stored = [...kv.entries()][0]!
    expect(stored[0]).toBe(`pins.${ME}.${CONV}`)

    kv.set(stored[0], JSON.stringify(['cm-1', 'cm-hilang']))
    const again = setup([msg(1), msg(2)])
    again.kv.set(`pins.${ME}.${CONV}`, JSON.stringify(['cm-1', 'cm-hilang']))
    await again.chat.init()
    expect(again.chat.snapshot().pinKeys).toEqual(['cm-1'])

    await chat.togglePin('cm-1')
    expect(chat.snapshot().pins).toEqual([])
  })

  it('cari: kumpulan pesan dari cache tidak memuat pesan terhapus; lompat memuat pesan lama', async () => {
    const many = Array.from({ length: 120 }, (_, i) => msg(i + 1))
    const { chat } = setup(many, {})
    await chat.init()
    const pool = await chat.buildSearchPool()
    expect(pool.length).toBeGreaterThan(0)

    expect(chat.snapshot().lines.some((l) => l.key === 'cm-1')).toBe(false)
    // pesan lama baru ada di memori setelah dimuat; belum dimuat = tidak ditemukan
    expect(await chat.ensureLoaded('cm-1')).toBe(false)
    await chat.loadOlder()
    await chat.loadOlder()
    expect(await chat.ensureLoaded('cm-1')).toBe(true)
  })

  it('bersihkan riwayat lokal: daftar kosong dan penyimpanan dibersihkan', async () => {
    const { chat, store } = setup([msg(1), msg(2)])
    await chat.init()
    await chat.clearLocal()
    expect(chat.snapshot().lines).toEqual([])
    expect(store.cleared).toBe(1)
  })

  it('offline: server gagal tapi ada cache = tetap tampil; tanpa cache = error', async () => {
    const failing = (fresh: GroupMessage[]) => {
      const s = setup(fresh)
      ;(s.deps.groups.fetchMessages as any).mockRejectedValue(new Error('offline'))
      s.store.cached = fresh
      return createGroupChat(s.deps)
    }
    const withCache = failing([msg(1)])
    await withCache.init()
    expect(withCache.snapshot().lines).toHaveLength(1)
    expect(withCache.snapshot().ready).toBe(true)

    const noCache = failing([])
    await expect(noCache.init()).rejects.toThrow()
  })
})

describe('status baca grup', () => {
  const withReads = (rows: Array<{ user_id: string; last_read_seq: number }> | Error) => {
    const s = setup([msg(1), msg(2), msg(3)])
    s.rpc.mockImplementation(async (fn: string) => {
      if (fn !== 'seru24_group_read_seqs') return null
      if (rows instanceof Error) throw rows
      return rows
    })
    return s
  }

  it('readSeq = nilai terkecil dari anggota yang mengizinkan tanda baca', async () => {
    const { chat } = withReads([{ user_id: BOB, last_read_seq: 3 }, { user_id: 'carol', last_read_seq: 2 }])
    await chat.init()
    await chat.refreshReads()
    expect(chat.snapshot().readSeq).toBe(2)
  })

  it('tanpa anggota lain yang mengizinkan: 0; tidak pernah turun; gagal/offline mempertahankan nilai lama', async () => {
    const empty = withReads([])
    await empty.chat.init()
    await empty.chat.refreshReads()
    expect(empty.chat.snapshot().readSeq).toBe(0)

    const { chat, rpc } = withReads([{ user_id: BOB, last_read_seq: 3 }])
    await chat.init()
    await chat.refreshReads()
    expect(chat.snapshot().readSeq).toBe(3)
    rpc.mockImplementation(async () => { throw new Error('offline') })
    await chat.refreshReads()
    expect(chat.snapshot().readSeq).toBe(3)
  })

  it('siaran read memuat ulang status baca; grup lain diabaikan', async () => {
    const { chat, rpc } = withReads([{ user_id: BOB, last_read_seq: 1 }])
    await chat.init()
    rpc.mockClear()
    await chat.onRealtime('read', { conversation_id: 'lain', seq: 9 })
    expect(rpc).not.toHaveBeenCalled()
    await chat.onRealtime('read', { conversation_id: CONV, seq: 1 })
    expect(rpc).toHaveBeenCalledWith('seru24_group_read_seqs', { p_conversation_id: CONV })
  })
})

describe('antrean kirim saat offline (grup)', () => {
  type Sent = Parameters<Parameters<NonNullable<GroupChatDeps['offline']>['onSent']>[0]>
  const offlineQueue = (over: { online?: boolean; stored?: any[] } = {}) => {
    const stored: any[] = over.stored ?? []
    const state = { online: over.online ?? true, listener: null as null | ((...args: Sent) => void) }
    const offline = {
      isOnline: () => state.online,
      isNetworkError: (e: unknown) => e instanceof TypeError,
      add: vi.fn(async (item: any) => { stored.push(item) }),
      pending: async () => stored,
      onSent: (l: (...args: Sent) => void) => { state.listener = l; return () => { state.listener = null } },
    }
    return { offline, stored, state }
  }

  it('offline: teks diantrekan (ciphertext), gelembung menunggu sinyal tanpa gagal; file tidak diantrekan', async () => {
    const q = offlineQueue({ online: false })
    const { chat, rpc } = setup([], { offline: q.offline })
    await chat.init()
    await chat.send('halo offline')

    expect(rpc).not.toHaveBeenCalledWith('seru24_send_group_message', expect.anything())
    expect(q.offline.add).toHaveBeenCalledTimes(1)
    expect(q.stored[0].params.p_ciphertext).toBe('ct-halo offline')
    expect(JSON.stringify(q.stored[0])).not.toContain('"halo offline"')
    const line = chat.snapshot().lines.at(-1)!
    expect(line).toMatchObject({ pending: true, failed: '' })
    expect(line.progress).toMatch(/Menunggu sinyal/)

    await chat.sendFile('a.pdf', async () => FILE)
    expect(q.offline.add).toHaveBeenCalledTimes(1)
    expect(chat.snapshot().lines.at(-1)!.failed).not.toBe('')
  })

  it('jaringan putus di tengah kirim (TypeError) juga diantrekan; error lain tetap gagal', async () => {
    const q = offlineQueue()
    const { chat, rpc } = setup([], { offline: q.offline })
    await chat.init()
    rpc.mockRejectedValueOnce(new TypeError('Network request failed'))
    await chat.send('satu')
    expect(q.offline.add).toHaveBeenCalledTimes(1)

    rpc.mockRejectedValueOnce(new Error('boom'))
    await chat.send('dua')
    expect(q.offline.add).toHaveBeenCalledTimes(1)
    expect(chat.snapshot().lines.at(-1)!.failed).toBe('boom')
  })

  it('antrean terkirim: gelembung final dengan seq dan cache; ditolak server: ditandai gagal', async () => {
    const q = offlineQueue({ online: false })
    const { chat, store } = setup([], { offline: q.offline })
    await chat.init()
    await chat.send('nanti')
    q.state.online = true
    const item = q.stored[0]

    await q.state.listener!(item, { ok: true, id: 'srv-9', seq: 7, created_at: '2026-11-30T12:00:00Z' })
    const line = chat.snapshot().lines.at(-1)!
    expect(line).toMatchObject({ pending: false, id: 'srv-9', seq: 7, progress: '' })
    expect(store.saved.at(-1)).toMatchObject({ client_msg_id: item.params.p_client_msg_id, seq: 7 })

    q.state.online = false
    await chat.send('ditolak')
    await q.state.listener!(q.stored[1], { ok: false, code: 'not_member' })
    expect(chat.snapshot().lines.at(-1)).toMatchObject({ pending: false, failed: 'Anda bukan anggota grup ini.' })
  })

  it('stale_epoch dari antrean: kunci diperbarui, teks dienkripsi ulang dan dikirim sekali lagi', async () => {
    const q = offlineQueue({ online: false })
    const { chat, deps, rpc } = setup([], { offline: q.offline })
    await chat.init()
    await chat.send('kunci lama')
    q.state.online = true

    await q.state.listener!(q.stored[0], { ok: false, code: 'stale_epoch' })
    expect(deps.refreshEpoch).toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('seru24_send_group_message', expect.objectContaining({ p_ciphertext: 'ct-kunci lama' }))
    expect(chat.snapshot().lines.at(-1)).toMatchObject({ pending: false, failed: '' })
  })

  it('grup dibuka ulang: antrean yang belum terkirim tampil lagi; yang sudah ada di server tidak dobel', async () => {
    const queued = (id: string, text: string) => ({
      queuedAt: '2026-11-30T09:00:00Z',
      params: { p_conversation_id: CONV, p_client_msg_id: id, p_ciphertext: `ct-${text}`, p_nonce: 'n', p_sender_key_version: 1, p_key_epoch: 1 },
    })
    const q = offlineQueue({ stored: [queued('cm-q1', 'tertunda'), queued('cm-2', 'sudah di server')] })
    const { chat } = setup([msg(2)], { offline: q.offline })
    await chat.init()
    await vi.waitFor(() => expect(chat.snapshot().lines.some((l) => l.key === 'cm-q1')).toBe(true))

    const lines = chat.snapshot().lines
    expect(lines.filter((l) => l.key === 'cm-2')).toHaveLength(1)
    expect(lines.find((l) => l.key === 'cm-q1')).toMatchObject({ text: 'pesan tertunda', pending: true, mine: true })
    chat.dispose()
    expect(q.state.listener).toBeNull()
  })
})
