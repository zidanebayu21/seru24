import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardApiRequest, guardPayload } from '../../../server/utils/request-guard'
import { createMockEvent } from '../../setup'

const ORIGIN = 'https://example.com'
const FILE_ID = '0b6f5c8e-2a7d-4c1e-9f3a-5d8b7e6a4c21'

/** Event dengan metode dan rawHeaders seperti yang diberikan Node. */
const apiEvent = (method: string, path: string, headers: Record<string, string> = {}) => {
  const event = createMockEvent(headers, `${ORIGIN}${path}`)
  const req = event.node.req as unknown as { method: string; rawHeaders: string[] }
  req.method = method
  req.rawHeaders = Object.entries(event.node.req.headers).flatMap(([name, value]) => [name, String(value)])
  return event
}

describe('request-guard', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
  })

  it('meloloskan permintaan yang sama dengan yang dikirim web dan aplikasi Android', async () => {
    await expect(guardApiRequest(apiEvent('POST', '/api/auth/login', {
      'content-type': 'text/plain',
      'content-length': '300',
      origin: ORIGIN,
    }))).resolves.toBeUndefined()
    await expect(guardApiRequest(apiEvent('PUT', `/api/files/${FILE_ID}/chunk`, {
      authorization: 'Bearer token',
      'content-type': 'application/octet-stream',
      'content-length': '3145728',
      'x-upload-offset': '0',
    }))).resolves.toBeUndefined()
    await expect(guardApiRequest(apiEvent('GET', `/api/files/${FILE_ID}/chunk?part=2`))).resolves.toBeUndefined()
    await expect(guardApiRequest(apiEvent('GET', '/api/app/latest'))).resolves.toBeUndefined()
  })

  it('menolak rute tidak dikenal (404), metode salah (405 + Allow), dan path mencurigakan (400)', async () => {
    await expect(guardApiRequest(apiEvent('GET', '/api/admin'))).rejects.toMatchObject({ statusCode: 404 })

    const wrongMethod = apiEvent('DELETE', '/api/auth/login')
    await expect(guardApiRequest(wrongMethod)).rejects.toMatchObject({ statusCode: 405 })
    expect(wrongMethod.node.res.getHeader('allow')).toBe('POST')

    await expect(guardApiRequest(apiEvent('GET', '/api/files/..%2f..%2fetc/chunk'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('menolak query di luar daftar, body tak terduga, dan Content-Type salah', async () => {
    await expect(guardApiRequest(apiEvent('GET', '/api/crypto/public-key?debug=1'))).rejects.toMatchObject({ statusCode: 400 })
    await expect(guardApiRequest(apiEvent('GET', `/api/files/${FILE_ID}/chunk?part=1&part=2`)))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(guardApiRequest(apiEvent('GET', '/api/app/latest', { 'content-length': '10' })))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(guardApiRequest(apiEvent('POST', '/api/auth/login', {
      'content-type': 'application/json',
      'content-length': '10',
    }))).rejects.toMatchObject({ statusCode: 415 })
  })

  it('mencatat penolakan sebagai security_input_blocked tanpa nilai input', async () => {
    const event = apiEvent('GET', '/api/app/latest?rahasia=nilai-pribadi')
    // IP lain: log keamanan dibatasi sekali per menit per jenis + IP, tes sebelumnya sudah memakai 127.0.0.1
    event.context.clientAddress = '192.0.2.77'
    await expect(guardApiRequest(event)).rejects.toThrow()
    const line = warn.mock.calls.map((call: unknown[]) => String(call[0])).find((text: string) => text.includes('security_input_blocked'))
    expect(line).toContain('query_unknown')
    expect(line).toContain('rahasia')
    expect(line).not.toContain('nilai-pribadi')
  })

  it('hanya mencatat pola serangan di query yang diizinkan (tidak menolak)', async () => {
    await expect(guardApiRequest(apiEvent('GET', '/api/app/latest?app=%3Cscript%3E'))).resolves.toBeUndefined()
    expect(warn.mock.calls.some((call: unknown[]) => String(call[0]).includes('security_input_detected'))).toBe(true)
  })

  it('guardPayload menolak kunci ganda dan field di luar daftar endpoint', async () => {
    const event = apiEvent('POST', '/api/auth/prelogin')
    await expect(guardPayload(event, '{"payload":{"identifier":"budi"}}', { identifier: 'budi' })).resolves.toBeUndefined()
    await expect(guardPayload(event, '{"payload":{"identifier":"a","identifier":"b"}}', { identifier: 'b' }))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(guardPayload(event, '{"payload":{"identifier":"a","role":"admin"}}', { identifier: 'a', role: 'admin' }))
      .rejects.toMatchObject({ statusCode: 400 })
  })
})
