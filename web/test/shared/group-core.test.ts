import { describe, expect, it, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { generateKeyPair, toBase64 } from '../../shared/crypto'
import { generateGroupKey, groupKeyCheck, wrapGroupKey } from '../../shared/group-crypto'
import { createGroups, type GroupKeyCache, type GroupMessage, type GroupTofuStore } from '../../shared/group-core'
import type { FileMessageBody } from '../../shared/file-core'

// Server palsu di memori: meniru kontrak RPC seru24_*group* (envelope per anggota, epoch, penghapusan envelope).
const USERS = ['alice', 'bob', 'carol', 'dave'] as const
type User = (typeof USERS)[number]

interface Envelope {
  epoch: number
  member: string
  wrapped_key: string
  nonce: string
  wrapped_by: string
  skv: number
  rkv: number
}

const setup = () => {
  const pairs = Object.fromEntries(USERS.map((u) => [u, generateKeyPair()])) as Record<User, ReturnType<typeof generateKeyPair>>
  const db = {
    conversationId: '',
    epoch: 0,
    members: new Set<string>(),
    keyChecks: new Map<number, string>(),
    envelopes: [] as Envelope[],
    name: { ciphertext: '', nonce: '', epoch: 1 },
    calls: [] as Array<{ fn: string; args: any }>,
  }
  const storeEnvelopes = (epoch: number, by: string, list: any[]) => {
    for (const e of list) {
      db.envelopes.push({ epoch, member: e.member_id, wrapped_key: e.wrapped_key, nonce: e.nonce, wrapped_by: by, skv: e.sender_key_version, rkv: e.recipient_key_version })
    }
  }

  const clientFor = (uid: User, keyCache?: GroupKeyCache, tofu?: GroupTofuStore) => {
    const rpc = vi.fn(async (fn: string, args: any = {}) => {
      db.calls.push({ fn, args })
      switch (fn) {
        case 'seru24_get_public_keys':
          return [{ key_version: 1, public_key: toBase64(pairs[args.p_user as User].publicKey), revoked: false }]
        case 'seru24_create_group':
          db.conversationId = args.p_conversation_id
          db.epoch = 1
          db.members = new Set(args.p_envelopes.map((e: any) => e.member_id))
          db.keyChecks.set(1, args.p_key_check)
          db.name = { ciphertext: args.p_name_ciphertext, nonce: args.p_name_nonce, epoch: 1 }
          storeEnvelopes(1, uid, args.p_envelopes)
          return { ok: true, conversation_id: db.conversationId }
        case 'seru24_list_groups':
          return db.members.has(uid)
            ? [{ id: db.conversationId, role: uid === 'alice' ? 'owner' : 'member', key_epoch: db.epoch, joined_epoch: 1, rotation_needed: false,
                 name_ciphertext: db.name.ciphertext, name_nonce: db.name.nonce, name_epoch: db.name.epoch, member_count: db.members.size }]
            : []
        case 'seru24_get_group_envelopes':
          return db.envelopes.filter((e) => e.member === uid).map((e) => ({
            key_epoch: e.epoch, key_check: db.keyChecks.get(e.epoch), wrapped_key: e.wrapped_key, nonce: e.nonce,
            wrapped_by: e.wrapped_by, sender_key_version: e.skv, recipient_key_version: e.rkv,
          }))
        case 'seru24_get_group_member_keys':
          return [...db.members].map((m) => ({ user_id: m, key_version: 1, public_key: toBase64(pairs[m as User].publicKey) }))
        case 'seru24_add_group_member':
          db.members.add(args.p_user)
          storeEnvelopes(db.epoch, uid, [{ member_id: args.p_user, wrapped_key: args.p_wrapped_key, nonce: args.p_nonce,
            sender_key_version: args.p_sender_key_version, recipient_key_version: args.p_recipient_key_version }])
          return { ok: true }
        case 'seru24_remove_group_member':
          if (args.p_new_epoch !== db.epoch + 1) return { ok: false, code: 'epoch_conflict' }
          db.members.delete(args.p_user)
          db.envelopes = db.envelopes.filter((e) => e.member !== args.p_user)
          db.epoch = args.p_new_epoch
          db.keyChecks.set(db.epoch, args.p_key_check)
          storeEnvelopes(db.epoch, uid, args.p_envelopes)
          return { ok: true }
        case 'seru24_rotate_group_key':
          if (args.p_new_epoch !== db.epoch + 1) return { ok: false, code: 'epoch_conflict' }
          db.epoch = args.p_new_epoch
          db.keyChecks.set(db.epoch, args.p_key_check)
          db.envelopes = db.envelopes.filter((e) => !args.p_envelopes.some((n: any) => n.member_id === e.member))
          storeEnvelopes(db.epoch, uid, args.p_envelopes)
          return { ok: true }
        case 'seru24_create_group_invite':
          return { ok: true, id: 'invite-1', expires_at: '2026-12-01T00:00:00Z' }
        default:
          throw new Error(`rpc tidak ditangani: ${fn}`)
      }
    })
    const me = { id: uid, username: uid, display_name: uid, has_keys: true, key_version: 1 }
    return createGroups({ rpc: rpc as any, getKeyring: () => ({ 1: pairs[uid].secretKey }), getMe: () => me, keyCache, tofu })
  }
  return { db, pairs, clientFor }
}

const asMessage = (db: { conversationId: string }, params: any, sender: string): GroupMessage => ({
  id: 'm1', conversation_id: db.conversationId, sender_id: sender, seq: 1, client_msg_id: params.p_client_msg_id, kind: 'text',
  ciphertext: params.p_ciphertext, nonce: params.p_nonce, sender_key_version: params.p_sender_key_version, key_epoch: params.p_key_epoch,
  reply_to: null, created_at: '2026-11-30T00:00:00Z', edited_at: null, deleted_at: null, expires_at: null,
})

describe('createGroups', () => {
  it('buat grup, anggota membuka nama dan pesan, server tidak melihat isi polos', async () => {
    const { db, clientFor } = setup()
    const alice = clientFor('alice')
    const res = await alice.createGroup('Tim Seru', ['bob', 'carol'])
    expect(res.ok).toBe(true)

    // conversation_id dibuat klien dan dipakai server apa adanya
    expect(db.conversationId).toMatch(/^[0-9a-f-]{36}$/)
    const created = db.calls.find((c) => c.fn === 'seru24_create_group')!.args
    expect(JSON.stringify(created)).not.toContain('Tim Seru')
    expect(created.p_envelopes.map((e: any) => e.member_id).sort()).toEqual(['alice', 'bob', 'carol'])

    const bob = clientFor('bob')
    const [summary] = await bob.listGroups()
    expect(await bob.groupName(summary!)).toBe('Tim Seru')

    const params = await alice.encryptText(db.conversationId, 1, 'halo semua')
    expect(params.p_sender_key_version).toBe(1)
    expect(await bob.decryptText(asMessage(db, params, 'alice'))).toBe('halo semua')
    expect(await clientFor('carol').decryptText(asMessage(db, params, 'alice'))).toBe('halo semua')
  })

  it('file: kunci file ikut terenkripsi di pesan grup; anggota lain membukanya, kind yang ditukar ditolak', async () => {
    const { db, clientFor } = setup()
    const alice = clientFor('alice')
    await alice.createGroup('Tim Seru', ['bob'])
    const file: FileMessageBody = {
      id: 'f0000000-0000-4000-8000-000000000009', name: 'laporan.pdf', mime: 'application/pdf', size: 99,
      key: 'A'.repeat(43) + '=', iv: 'B'.repeat(16),
    }
    const params = await alice.encryptFile(db.conversationId, 1, file)
    expect(params).toMatchObject({ p_kind: 'file', p_attachment_id: file.id })
    expect(JSON.stringify(params)).not.toContain(file.key)

    const message = { ...asMessage(db, params, 'alice'), kind: 'file' as const }
    expect(await clientFor('bob').decryptFile(message)).toEqual(file)
    expect(await clientFor('bob').decryptText(message)).toBeNull()
    // kind ikut di AAD: pesan file yang diklaim sebagai teks (atau sebaliknya) tidak terbuka
    expect(await clientFor('bob').decryptFile({ ...message, kind: 'text' })).toBeNull()
  })

  it('TOFU: kunci anggota yang berubah ditandai, memblokir undang dan rotasi sampai dipercayai', async () => {
    const { db, pairs, clientFor } = setup()
    const notes = new Map<string, string>()
    const tofu: GroupTofuStore = { get: async (k) => notes.get(k) ?? null, set: async (k, v) => void notes.set(k, v) }
    const alice = clientFor('alice', undefined, tofu)
    await alice.createGroup('Tim Seru', ['bob', 'carol'])

    // pertama dilihat: dicatat (sama dengan catatan chat 1-ke-1), tidak ada yang berubah
    expect(await alice.changedMemberKeys(db.conversationId)).toEqual([])
    expect(notes.get('seru24:tofu:alice:bob')).toBe(toBase64(pairs.bob.publicKey))

    // server (atau bob) mengganti kunci bob
    pairs.bob = generateKeyPair()
    expect(await alice.changedMemberKeys(db.conversationId)).toEqual(['bob'])
    await expect(alice.rotateKey(db.conversationId)).rejects.toThrow(/Kunci keamanan/)
    await expect(alice.removeMember(db.conversationId, 'carol')).rejects.toThrow(/Kunci keamanan/)

    await alice.trustMemberKey('bob')
    expect(await alice.changedMemberKeys(db.conversationId)).toEqual([])
    expect((await alice.rotateKey(db.conversationId)).ok).toBe(true)
  })

  it('cache kunci: pesan yang sudah pernah dibuka tetap terbaca tanpa jaringan', async () => {
    const { db, pairs, clientFor } = setup()
    await clientFor('alice').createGroup('Tim Seru', ['bob'])
    const params = await clientFor('alice').encryptText(db.conversationId, 1, 'sudah pernah dibaca')
    const message = asMessage(db, params, 'alice')

    const stored = new Map<string, Uint8Array>()
    const keyCache: GroupKeyCache = {
      get: async (conversationId, epoch) => stored.get(`${conversationId}:${epoch}`) ?? null,
      set: async (conversationId, epoch, key) => void stored.set(`${conversationId}:${epoch}`, Uint8Array.from(key)),
    }
    expect(await clientFor('bob', keyCache).decryptText(message)).toBe('sudah pernah dibaca')
    expect(stored.size).toBe(1)

    const offline = createGroups({
      rpc: vi.fn(async () => { throw new Error('offline') }) as any,
      getKeyring: () => ({ 1: pairs.bob.secretKey }),
      getMe: () => ({ id: 'bob', username: 'bob', display_name: 'bob', has_keys: true, key_version: 1 }),
      keyCache,
    })
    expect(await offline.decryptText(message)).toBe('sudah pernah dibaca')
    // tanpa cache dan tanpa jaringan, pesan yang sama tidak bisa dibuka
    const nothing = createGroups({
      rpc: vi.fn(async () => { throw new Error('offline') }) as any,
      getKeyring: () => ({ 1: pairs.bob.secretKey }),
      getMe: () => ({ id: 'bob', username: 'bob', display_name: 'bob', has_keys: true, key_version: 1 }),
    })
    expect(await nothing.decryptText(message)).toBeNull()
  })

  it('pesan yang diubah atau diklaim pengirim lain tidak terbuka', async () => {
    const { db, clientFor } = setup()
    const alice = clientFor('alice')
    await alice.createGroup('Tim Seru', ['bob'])
    const params = await alice.encryptText(db.conversationId, 1, 'rahasia')
    const bob = clientFor('bob')

    expect(await bob.decryptText({ ...asMessage(db, params, 'alice'), sender_id: 'carol' })).toBeNull()
    expect(await bob.decryptText({ ...asMessage(db, params, 'alice'), key_epoch: 2 })).toBeNull()
    expect(await bob.decryptText({ ...asMessage(db, params, 'alice'), deleted_at: '2026-11-30T01:00:00Z' })).toBeNull()
  })

  it('envelope yang ditukar server (key_check tidak cocok) ditolak', async () => {
    const { db, pairs, clientFor } = setup()
    const alice = clientFor('alice')
    await alice.createGroup('Tim Seru', ['bob'])
    const params = await alice.encryptText(db.conversationId, 1, 'rahasia')

    // server mengganti envelope bob dengan group key lain yang dibungkus dengan benar
    const fake = generateGroupKey()
    const forged = wrapGroupKey(pairs.alice.secretKey, pairs.bob.publicKey, fake, {
      conversationId: db.conversationId, keyEpoch: 1,
      wrapper: { userId: 'alice', keyVersion: 1 }, recipient: { userId: 'bob', keyVersion: 1 },
    })
    const bobEnvelope = db.envelopes.find((e) => e.member === 'bob')!
    bobEnvelope.wrapped_key = forged.wrapped_key
    bobEnvelope.nonce = forged.nonce
    expect(groupKeyCheck(fake, db.conversationId, 1)).not.toBe(db.keyChecks.get(1))

    const bob = clientFor('bob')
    expect(await bob.decryptText(asMessage(db, params, 'alice'))).toBeNull()
    await expect(bob.encryptText(db.conversationId, 1, 'tidak boleh')).rejects.toThrow('tidak tersedia')
  })

  it('undang anggota: admin membungkus group key yang sama untuk anggota baru', async () => {
    const { db, clientFor } = setup()
    const alice = clientFor('alice')
    await alice.createGroup('Tim Seru', ['bob'])
    const params = await alice.encryptText(db.conversationId, 1, 'sebelum carol')

    expect((await alice.addMember(db.conversationId, 'carol')).ok).toBe(true)
    const added = db.calls.find((c) => c.fn === 'seru24_add_group_member')!.args
    expect(added.p_key_epoch).toBe(1)
    expect(added.p_wrapped_key).toHaveLength(64)
    expect(added.p_nonce).toHaveLength(16)

    // carol bisa membaca karena envelope epoch 1 miliknya valid dan lolos key_check
    expect(await clientFor('carol').decryptText(asMessage(db, params, 'alice'))).toBe('sebelum carol')
  })

  it('keluarkan anggota: epoch naik, anggota tersisa membaca epoch baru, yang dikeluarkan tidak', async () => {
    const { db, clientFor } = setup()
    const alice = clientFor('alice')
    await alice.createGroup('Tim Seru', ['bob', 'dave'])

    expect((await alice.removeMember(db.conversationId, 'dave')).ok).toBe(true)
    const removed = db.calls.find((c) => c.fn === 'seru24_remove_group_member')!.args
    expect(removed.p_new_epoch).toBe(2)
    expect(removed.p_envelopes.map((e: any) => e.member_id).sort()).toEqual(['alice', 'bob'])
    expect(db.epoch).toBe(2)

    const params = await alice.encryptText(db.conversationId, 2, 'setelah dave keluar')
    expect(await clientFor('bob').decryptText(asMessage(db, params, 'alice'))).toBe('setelah dave keluar')
    expect(await clientFor('dave').decryptText(asMessage(db, params, 'alice'))).toBeNull()
  })

  it('link undangan: server hanya menerima SHA-256 token', async () => {
    const { db, clientFor } = setup()
    const alice = clientFor('alice')
    await alice.createGroup('Tim Seru', ['bob'])

    const res = await alice.createInvite(db.conversationId, { expiresInSeconds: 3600, maxUses: 5 })
    expect(res.ok).toBe(true)
    const token = res.invite!.token
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const sent = db.calls.find((c) => c.fn === 'seru24_create_group_invite')!.args
    expect(sent.p_token_hash).toBe(bytesToHex(sha256(utf8ToBytes(token))))
    expect(JSON.stringify(sent)).not.toContain(token)
    expect(sent.p_expires_in_seconds).toBe(3600)
    expect(sent.p_max_uses).toBe(5)
  })

  it('validasi input klien', async () => {
    const { clientFor } = setup()
    const alice = clientFor('alice')
    await expect(alice.createGroup('   ', ['bob'])).rejects.toThrow('Nama grup')
    await expect(alice.createGroup('Tim', ['alice'])).rejects.toThrow('minimal satu anggota')
  })
})
