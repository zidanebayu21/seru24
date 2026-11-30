// Kripto grup chat E2EE, dipakai web dan mobile (rancangan: doc/group.md, migrasi: 20261130100000_seru24_groups.sql).
//   group key : 32 byte acak per epoch; server hanya menyimpan envelope per anggota, tidak pernah bentuk polosnya.
//   envelope  : X25519 (RFC 7748) -> HKDF-SHA256 (RFC 5869) -> AES-256-GCM (NIST SP 800-38D)
//   key_check : HMAC-SHA256 (RFC 2104) atas group key, dicocokkan di perangkat sebelum group key dipakai
//               atau dibungkus ulang untuk orang yang diundang.
// OWASP ASVS V6.4: kunci tidak pernah terekspos ke server; V6.3.1: CSPRNG untuk kunci dan nonce.

import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import {
  KEY_BYTES,
  fromBase64,
  messageAad,
  open,
  seal,
  toBase64,
  type EncryptedPayload,
  type MessageContext,
  type PartyKey,
} from './crypto'

const INFO_GROUP_WRAP = 'seru24/v1/group-wrap'
const INFO_GROUP_MSG = 'seru24/v1/group-msg'
const LABEL_GROUP_CHECK = 'seru24/v1/group-key-check'

/** Cocok dengan kolom group_key_envelopes: wrapped_key 48 byte (64 karakter base64), nonce 12 byte (16 karakter). */
export interface GroupEnvelope {
  wrapped_key: string
  nonce: string
}

/** Siapa membungkus untuk siapa, di grup dan epoch mana. Kedua sisi harus memakai nilai yang sama. */
export interface WrapContext {
  conversationId: string
  keyEpoch: number
  /** Pembungkus (wrapped_by) dan versi kunci pribadinya (sender_key_version). */
  wrapper: PartyKey
  /** Penerima (member_id) dan versi kunci pribadinya (recipient_key_version). */
  recipient: PartyKey
}

export const generateGroupKey = (): Uint8Array => randomBytes(KEY_BYTES)

const checkMac = (groupKey: Uint8Array, conversationId: string, keyEpoch: number): Uint8Array =>
  hmac(sha256, groupKey, utf8ToBytes(`${LABEL_GROUP_CHECK}|${conversationId}|${keyEpoch}`))

/** key_check untuk group_key_epochs.key_check: base64 dari HMAC-SHA256 (44 karakter). */
export const groupKeyCheck = (groupKey: Uint8Array, conversationId: string, keyEpoch: number): string =>
  toBase64(checkMac(groupKey, conversationId, keyEpoch))

/** Membandingkan dengan key_check dari server dalam waktu konstan. */
export const verifyGroupKeyCheck = (
  groupKey: Uint8Array,
  conversationId: string,
  keyEpoch: number,
  expected: string,
): boolean => {
  let given: Uint8Array
  try {
    given = fromBase64(expected)
  } catch {
    return false
  }
  const actual = checkMac(groupKey, conversationId, keyEpoch)
  let diff = actual.length ^ given.length
  for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ (given[i] ?? 0)
  return diff === 0
}

const wrapKeyFor = (mySecretKey: Uint8Array, peerPublicKey: Uint8Array, ctx: WrapContext): Uint8Array => {
  const shared = x25519.getSharedSecret(mySecretKey, peerPublicKey)
  const info = `${INFO_GROUP_WRAP}|${ctx.keyEpoch}|${ctx.wrapper.userId}:${ctx.wrapper.keyVersion}|${ctx.recipient.userId}:${ctx.recipient.keyVersion}`
  const key = hkdf(sha256, shared, utf8ToBytes(ctx.conversationId), utf8ToBytes(info), KEY_BYTES)
  shared.fill(0)
  return key
}

const wrapAad = (ctx: WrapContext): Uint8Array =>
  utf8ToBytes(`${ctx.conversationId}|${ctx.keyEpoch}|${ctx.recipient.userId}`)

/** Dipanggil pembungkus: mySecretKey = kunci privat pembungkus, recipientPublicKey = kunci publik penerima. */
export const wrapGroupKey = (
  mySecretKey: Uint8Array,
  recipientPublicKey: Uint8Array,
  groupKey: Uint8Array,
  ctx: WrapContext,
): GroupEnvelope => {
  const key = wrapKeyFor(mySecretKey, recipientPublicKey, ctx)
  const sealed = seal(key, groupKey, wrapAad(ctx))
  key.fill(0)
  return { wrapped_key: sealed.ciphertext, nonce: sealed.nonce }
}

/**
 * Dipanggil penerima: mySecretKey = kunci privat penerima, wrapperPublicKey = kunci publik pembungkus
 * (versi ctx.wrapper.keyVersion). Hasilnya WAJIB dicek dengan verifyGroupKeyCheck sebelum dipakai.
 */
export const unwrapGroupKey = (
  mySecretKey: Uint8Array,
  wrapperPublicKey: Uint8Array,
  envelope: GroupEnvelope,
  ctx: WrapContext,
): Uint8Array => {
  const key = wrapKeyFor(mySecretKey, wrapperPublicKey, ctx)
  try {
    return open(key, { ciphertext: envelope.wrapped_key, nonce: envelope.nonce }, wrapAad(ctx))
  } finally {
    key.fill(0)
  }
}

/** Kunci simetris pesan dan nama grup untuk satu epoch. */
export const deriveGroupMessageKey = (groupKey: Uint8Array, conversationId: string, keyEpoch: number): Uint8Array =>
  hkdf(sha256, groupKey, utf8ToBytes(conversationId), utf8ToBytes(`${INFO_GROUP_MSG}|${keyEpoch}`), KEY_BYTES)

/** AAD pesan grup: AAD pesan 1-ke-1 ditambah key_epoch, sehingga ciphertext tidak bisa dipindah antar epoch. */
export const groupMessageAad = (ctx: MessageContext, keyEpoch: number): Uint8Array =>
  Uint8Array.from([...messageAad(ctx), ...utf8ToBytes(`|${keyEpoch}`)])

export const encryptGroupMessage = <T>(
  groupKey: Uint8Array,
  body: T,
  ctx: MessageContext,
  keyEpoch: number,
): EncryptedPayload => {
  const key = deriveGroupMessageKey(groupKey, ctx.conversationId, keyEpoch)
  return seal(key, utf8ToBytes(JSON.stringify(body)), groupMessageAad(ctx, keyEpoch))
}

export const decryptGroupMessage = <T>(
  groupKey: Uint8Array,
  payload: EncryptedPayload,
  ctx: MessageContext,
  keyEpoch: number,
): T => {
  const key = deriveGroupMessageKey(groupKey, ctx.conversationId, keyEpoch)
  return JSON.parse(new TextDecoder().decode(open(key, payload, groupMessageAad(ctx, keyEpoch)))) as T
}

const nameAad = (conversationId: string, nameEpoch: number): Uint8Array =>
  utf8ToBytes(`${conversationId}|${nameEpoch}|name`)

/** Nama grup memakai kunci pesan epoch nameEpoch; AAD mengikatnya ke grup dan epoch. */
export const encryptGroupName = (
  groupKey: Uint8Array,
  conversationId: string,
  nameEpoch: number,
  name: string,
): EncryptedPayload =>
  seal(deriveGroupMessageKey(groupKey, conversationId, nameEpoch), utf8ToBytes(name), nameAad(conversationId, nameEpoch))

export const decryptGroupName = (
  groupKey: Uint8Array,
  conversationId: string,
  nameEpoch: number,
  payload: EncryptedPayload,
): string =>
  new TextDecoder().decode(
    open(deriveGroupMessageKey(groupKey, conversationId, nameEpoch), payload, nameAad(conversationId, nameEpoch)),
  )
