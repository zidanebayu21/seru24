import { afterEach, describe, expect, it, vi } from 'vitest'
import { auditLine, finishApiAudit, startApiAudit } from '../../../server/utils/api-audit'
import { createMockEvent } from '../../setup'

describe('api-audit', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('membuat trace_id sendiri (mengabaikan nilai klien) dan memasang x-request-id + no-store', () => {
    const event = createMockEvent({ 'x-request-id': 'palsu\nbaris-log' }, 'https://example.com/api/auth/login')
    startApiAudit(event)
    expect(event.context.traceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(event.node.res.getHeader('x-request-id')).toBe(event.context.traceId)
    expect(event.node.res.getHeader('cache-control')).toBe('no-store')
  })

  it('baris audit memuat status, pengguna, IP, durasi, dan path tanpa query', () => {
    const event = createMockEvent({ 'user-agent': 'seru24-test' }, 'https://example.com/api/files/x/chunk?part=1')
    startApiAudit(event)
    event.context.auditUserId = 'user-1'
    event.node.res.statusCode = 201
    expect(auditLine(event)).toMatchObject({
      method: 'GET',
      path: '/api/files/x/chunk',
      status: 201,
      user_id: 'user-1',
      ip: '127.0.0.1',
      ua: 'seru24-test',
    })
    expect(auditLine(event).duration_ms).toBeGreaterThanOrEqual(0)
  })

  it('finishApiAudit menulis satu baris console hanya untuk permintaan yang diaudit', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    finishApiAudit(createMockEvent({}, 'https://example.com/'))
    expect(info).not.toHaveBeenCalled()

    const event = createMockEvent({}, 'https://example.com/api/app/latest')
    startApiAudit(event)
    finishApiAudit(event)
    expect(info).toHaveBeenCalledTimes(1)
    expect(String(info.mock.calls[0]![0])).toContain(String(event.context.traceId))
    // hook error lalu afterResponse untuk permintaan yang sama: tetap satu baris
    finishApiAudit(event, 500)
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('status dari hook error dipakai untuk penolakan', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const event = createMockEvent({}, 'https://example.com/api/admin')
    startApiAudit(event)
    finishApiAudit(event, 404)
    expect(String(info.mock.calls[0]![0])).toContain('"status":404')
  })
})
