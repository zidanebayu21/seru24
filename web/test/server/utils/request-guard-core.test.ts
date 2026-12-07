import { describe, expect, it } from 'vitest'
import {
  HEADER_LIMITS,
  JSON_LIMITS,
  QUERY_LIMITS,
  checkBody,
  checkCookies,
  checkFields,
  checkHeaders,
  checkJsonText,
  checkQuery,
  detectAttackPattern,
  mediaType,
} from '../../../server/utils/request-guard-core'

const raw = (headers: Array<[string, string]>) => headers.flat()

describe('request-guard-core: header', () => {
  it('meloloskan header wajar dari browser dan aplikasi Android', () => {
    expect(checkHeaders(raw([
      ['Host', 'seru24.vercel.app'],
      ['Content-Type', 'text/plain;charset=UTF-8'],
      ['Origin', 'https://seru24.vercel.app'],
      ['Sec-Fetch-Site', 'same-origin'],
      ['Accept', '*/*'],
      ['Cookie', '__Host-seru24_rt=abc; theme=dark'],
    ]))).toBeNull()
  })

  it('menolak header terlalu banyak / terlalu besar dengan 431', () => {
    const many = Array.from({ length: HEADER_LIMITS.count + 1 }, (_, i): [string, string] => [`x-h${i}`, '1'])
    expect(checkHeaders(raw(many))).toMatchObject({ status: 431, code: 'header_too_many' })
    expect(checkHeaders(raw([['x-big', 'a'.repeat(HEADER_LIMITS.valueBytes + 1)]])))
      .toMatchObject({ status: 431, code: 'header_too_large', field: 'x-big' })
    // cookie boleh lebih panjang dari header lain
    expect(checkHeaders(raw([['cookie', 'a'.repeat(HEADER_LIMITS.valueBytes + 1)]]))).toBeNull()
    const total = Array.from({ length: 9 }, (_, i): [string, string] => [`x-t${i}`, 'a'.repeat(4000)])
    expect(checkHeaders(raw(total))).toMatchObject({ status: 431, code: 'header_too_large' })
  })

  it('menolak header tunggal yang ganda dan Transfer-Encoding + Content-Length (RFC 9112 §6.1)', () => {
    expect(checkHeaders(raw([['Authorization', 'Bearer a'], ['authorization', 'Bearer b']])))
      .toMatchObject({ status: 400, code: 'header_duplicate', field: 'authorization' })
    expect(checkHeaders(raw([['Transfer-Encoding', 'chunked'], ['Content-Length', '5']])))
      .toMatchObject({ status: 400, code: 'header_smuggling' })
    // header non-tunggal (mis. accept) boleh muncul lebih dari sekali
    expect(checkHeaders(raw([['accept', 'a'], ['accept', 'b']]))).toBeNull()
  })

  it('menolak CR/LF/NUL di nilai dan nama header yang bukan token', () => {
    expect(checkHeaders(raw([['x-a', 'ok\r\nSet-Cookie: x=1']]))).toMatchObject({ status: 400, code: 'header_invalid' })
    expect(checkHeaders(raw([['x a', 'ok']]))).toMatchObject({ status: 400, code: 'header_invalid' })
  })

  it('menolak cookie refresh ganda (cookie tossing)', () => {
    expect(checkCookies(undefined)).toBeNull()
    expect(checkCookies('__Host-seru24_rt=a; other=1')).toBeNull()
    expect(checkCookies('__Host-seru24_rt=a; __Host-seru24_rt=b')).toMatchObject({ status: 400, code: 'cookie_duplicate' })
  })
})

describe('request-guard-core: query', () => {
  it('meloloskan query yang diizinkan dan mengembalikan nilai terdekode', () => {
    expect(checkQuery('', [])).toEqual({ violation: null, values: [] })
    expect(checkQuery('part=3', ['part'])).toEqual({ violation: null, values: ['3'] })
    expect(checkQuery('day=2026-12-01&dryRun=1', ['day', 'dryRun']).values).toEqual(['2026-12-01', '1'])
    expect(checkQuery('app=a+b%20c', ['app']).values).toEqual(['a b c'])
  })

  it('menolak parameter ganda (HTTP Parameter Pollution), tidak dikenal, dan encoding rusak', () => {
    expect(checkQuery('part=1&part=2', ['part']).violation).toMatchObject({ status: 400, code: 'query_duplicate' })
    expect(checkQuery('part=1&debug=1', ['part']).violation).toMatchObject({ status: 400, code: 'query_unknown', field: 'debug' })
    expect(checkQuery('part=%E0%A4%A', ['part']).violation).toMatchObject({ status: 400, code: 'query_encoding' })
  })

  it('menolak query terlalu besar / terlalu banyak dengan 414', () => {
    expect(checkQuery(`a=${'x'.repeat(QUERY_LIMITS.bytes)}`, ['a']).violation).toMatchObject({ status: 414 })
    expect(checkQuery(`a=${'x'.repeat(QUERY_LIMITS.valueBytes + 1)}`, ['a']).violation)
      .toMatchObject({ status: 414, code: 'query_too_large' })
    const many = Array.from({ length: QUERY_LIMITS.params + 1 }, (_, i) => `p${i}=1`).join('&')
    expect(checkQuery(many, []).violation).toMatchObject({ status: 414, code: 'query_too_many' })
  })
})

describe('request-guard-core: body', () => {
  const envelope = { contentType: 'text/plain', maxBytes: 16_384 }
  const none = { contentType: null, maxBytes: 0 }

  it('mediaType membuang parameter', () => {
    expect(mediaType('Text/Plain; charset=UTF-8')).toBe('text/plain')
    expect(mediaType(undefined)).toBe('')
  })

  it('meloloskan body yang sesuai rute', () => {
    expect(checkBody(envelope, { contentType: 'text/plain;charset=UTF-8', contentLength: '200' })).toBeNull()
    expect(checkBody(none, {})).toBeNull()
    expect(checkBody(none, { contentLength: '0' })).toBeNull()
  })

  it('menolak body di rute tanpa body, Content-Type salah (415), dan ukuran berlebih (413)', () => {
    expect(checkBody(none, { contentLength: '5' })).toMatchObject({ status: 400, code: 'body_unexpected' })
    expect(checkBody(none, { transferEncoding: 'chunked' })).toMatchObject({ status: 400, code: 'body_unexpected' })
    expect(checkBody(envelope, { contentType: 'application/json', contentLength: '10' }))
      .toMatchObject({ status: 415, code: 'content_type_unsupported' })
    expect(checkBody(envelope, { contentType: 'text/plain', contentLength: '20000' })).toMatchObject({ status: 413 })
    expect(checkBody(envelope, { contentLength: '-1' })).toMatchObject({ status: 400, code: 'body_length_invalid' })
  })
})

describe('request-guard-core: JSON dan field', () => {
  it('meloloskan JSON wajar, termasuk string berisi tanda kutip dan kurung', () => {
    expect(checkJsonText('{"request_id":"a","payload":{"identifier":"a\\"b{c}","list":[1,{"x":1}]}}')).toBeNull()
  })

  it('menolak kunci ganda pada objek yang sama, termasuk yang disamarkan escape unicode', () => {
    expect(checkJsonText('{"a":1,"a":2}')).toMatchObject({ status: 400, code: 'json_duplicate_key', field: 'a' })
    expect(checkJsonText('{"a":1,"\\u0061":2}')).toMatchObject({ code: 'json_duplicate_key' })
    // kunci sama di objek berbeda boleh
    expect(checkJsonText('{"a":{"x":1},"b":{"x":2}}')).toBeNull()
  })

  it('menolak nesting terlalu dalam dan kunci terlalu banyak (JSON bomb)', () => {
    const deep = '['.repeat(JSON_LIMITS.depth + 1) + ']'.repeat(JSON_LIMITS.depth + 1)
    expect(checkJsonText(deep)).toMatchObject({ status: 400, code: 'json_too_deep' })
    const keys = Array.from({ length: JSON_LIMITS.keys + 1 }, (_, i) => `"k${i}":1`).join(',')
    expect(checkJsonText(`{${keys}}`)).toMatchObject({ status: 400, code: 'json_too_many_keys' })
  })

  it('menolak field di luar daftar (mass assignment)', () => {
    expect(checkFields({ identifier: 'a' }, ['identifier'])).toBeNull()
    expect(checkFields({ identifier: 'a', role: 'admin' }, ['identifier']))
      .toMatchObject({ status: 400, code: 'field_unknown', field: 'role' })
  })
})

describe('request-guard-core: deteksi pola serangan', () => {
  it('mengenali XSS, SQLi, traversal, dan command injection', () => {
    expect(detectAttackPattern(['<script>alert(1)</script>'])).toBe('xss')
    expect(detectAttackPattern(['x" onerror=alert(1)'])).toBe('xss')
    expect(detectAttackPattern(["' OR 1=1 --"])).toBe('sqli')
    expect(detectAttackPattern(['1 UNION SELECT password FROM users'])).toBe('sqli')
    expect(detectAttackPattern(['../../etc/passwd'])).toBe('traversal')
    expect(detectAttackPattern(['a; curl http://x'])).toBe('command')
  })

  it('tidak menandai teks wajar', () => {
    expect(detectAttackPattern(['Budi Santoso', 'budi_99', 'budi@mail.com', 'Mozilla/5.0 (Linux; Android 14)'])).toBeNull()
  })
})
