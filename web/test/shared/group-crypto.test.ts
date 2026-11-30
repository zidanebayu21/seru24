import { describe, expect, it } from 'vitest'
import { generateKeyPair, type MessageContext } from '../../shared/crypto'
import {
  decryptGroupMessage,
  decryptGroupName,
  encryptGroupMessage,
  encryptGroupName,
  generateGroupKey,
  groupKeyCheck,
  unwrapGroupKey,
  verifyGroupKeyCheck,
  wrapGroupKey,
  type WrapContext,
} from '../../shared/group-crypto'

const CONVERSATION = '0b8f6c5e-0000-4000-8000-000000000001'
const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000001'
const MEMBER = 'bbbbbbbb-0000-4000-8000-000000000002'

const wrapCtx = (over: Partial<WrapContext> = {}): WrapContext => ({
  conversationId: CONVERSATION,
  keyEpoch: 1,
  wrapper: { userId: ADMIN, keyVersion: 1 },
  recipient: { userId: MEMBER, keyVersion: 2 },
  ...over,
})

const msgCtx = (over: Partial<MessageContext> = {}): MessageContext => ({
  conversationId: CONVERSATION,
  senderId: ADMIN,
  clientMsgId: 'cccccccc-0000-4000-8000-000000000003',
  kind: 'text',
  ...over,
})

describe('envelope group key', () => {
  it('bisa dibuka penerima dan ukurannya cocok dengan kolom server', () => {
    const admin = generateKeyPair()
    const member = generateKeyPair()
    const groupKey = generateGroupKey()

    const envelope = wrapGroupKey(admin.secretKey, member.publicKey, groupKey, wrapCtx())
    // varchar(64) dan varchar(16) di group_key_envelopes
    expect(envelope.wrapped_key).toHaveLength(64)
    expect(envelope.nonce).toHaveLength(16)

    expect(unwrapGroupKey(member.secretKey, admin.publicKey, envelope, wrapCtx())).toEqual(groupKey)
  })

  it('terikat ke epoch, penerima, versi kunci, dan pemegang kunci privat', () => {
    const admin = generateKeyPair()
    const member = generateKeyPair()
    const outsider = generateKeyPair()
    const envelope = wrapGroupKey(admin.secretKey, member.publicKey, generateGroupKey(), wrapCtx())
    const open = (secret: Uint8Array, ctx: WrapContext) => () => unwrapGroupKey(secret, admin.publicKey, envelope, ctx)

    expect(open(member.secretKey, wrapCtx({ keyEpoch: 2 }))).toThrow()
    expect(open(member.secretKey, wrapCtx({ recipient: { userId: MEMBER, keyVersion: 3 } }))).toThrow()
    expect(open(member.secretKey, wrapCtx({ recipient: { userId: 'dddddddd-0000-4000-8000-000000000004', keyVersion: 2 } }))).toThrow()
    expect(open(outsider.secretKey, wrapCtx())).toThrow()
  })
})

describe('key_check', () => {
  it('cocok hanya untuk kunci, grup, dan epoch yang benar', () => {
    const groupKey = generateGroupKey()
    const check = groupKeyCheck(groupKey, CONVERSATION, 1)
    // varchar(44) dan regex SQL: 43 karakter base64 + '='
    expect(check).toMatch(/^[A-Za-z0-9+/]{43}=$/)

    expect(verifyGroupKeyCheck(groupKey, CONVERSATION, 1, check)).toBe(true)
    expect(verifyGroupKeyCheck(generateGroupKey(), CONVERSATION, 1, check)).toBe(false)
    expect(verifyGroupKeyCheck(groupKey, CONVERSATION, 2, check)).toBe(false)
    expect(verifyGroupKeyCheck(groupKey, 'grup-lain', 1, check)).toBe(false)
    expect(verifyGroupKeyCheck(groupKey, CONVERSATION, 1, 'bukan-base64!')).toBe(false)
    expect(verifyGroupKeyCheck(groupKey, CONVERSATION, 1, '')).toBe(false)
  })
})

describe('pesan dan nama grup', () => {
  it('pesan terikat ke epoch, pengirim, dan kunci grup', () => {
    const groupKey = generateGroupKey()
    const payload = encryptGroupMessage(groupKey, { t: 'halo grup' }, msgCtx(), 1)

    expect(decryptGroupMessage(groupKey, payload, msgCtx(), 1)).toEqual({ t: 'halo grup' })
    expect(() => decryptGroupMessage(groupKey, payload, msgCtx(), 2)).toThrow()
    expect(() => decryptGroupMessage(groupKey, payload, msgCtx({ senderId: MEMBER }), 1)).toThrow()
    expect(() => decryptGroupMessage(generateGroupKey(), payload, msgCtx(), 1)).toThrow()
  })

  it('nama terikat ke grup dan epoch', () => {
    const groupKey = generateGroupKey()
    const payload = encryptGroupName(groupKey, CONVERSATION, 1, 'Tim Seru 🚀')

    expect(decryptGroupName(groupKey, CONVERSATION, 1, payload)).toBe('Tim Seru 🚀')
    expect(() => decryptGroupName(groupKey, 'grup-lain', 1, payload)).toThrow()
    expect(() => decryptGroupName(groupKey, CONVERSATION, 2, payload)).toThrow()
  })
})
