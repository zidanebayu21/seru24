import { describe, expect, it } from 'vitest'
import {
  ALERT_THRESHOLDS,
  ALERT_WINDOW_MS,
  buildSecurityAlertEmail,
  recordSecurityEvent,
} from '../../../server/utils/security-alert'

describe('recordSecurityEvent', () => {
  it('memicu sekali saat ambang tercapai, lalu diam sampai jendela berikutnya', () => {
    const code = 'security_input_detected'
    const threshold = ALERT_THRESHOLDS[code]!
    const start = 1_000_000
    for (let i = 1; i < threshold; i++) expect(recordSecurityEvent(code, '192.0.2.1', start)).toBeNull()
    const trigger = recordSecurityEvent(code, '192.0.2.2', start)
    expect(trigger).toMatchObject({ code, count: threshold })
    expect(trigger?.topIps[0]).toEqual(['192.0.2.1', threshold - 1])
    expect(recordSecurityEvent(code, '192.0.2.1', start + 1)).toBeNull()
    for (let i = 1; i < threshold; i++) recordSecurityEvent(code, '192.0.2.3', start + ALERT_WINDOW_MS)
    expect(recordSecurityEvent(code, '192.0.2.3', start + ALERT_WINDOW_MS)).not.toBeNull()
  })

  it('login_throttled langsung darurat; kejadian tanpa ambang diabaikan', () => {
    expect(recordSecurityEvent('login_throttled', '198.51.100.7', 5_000_000)?.count).toBe(1)
    expect(recordSecurityEvent('kejadian_biasa', '198.51.100.7', 5_000_000)).toBeNull()
  })
})

describe('buildSecurityAlertEmail', () => {
  it('menandai darurat dan meng-escape HTML', () => {
    const mail = buildSecurityAlertEmail({ code: '<x>', count: 3, topIps: [['<b>1.2.3.4</b>', 3]] }, new Date('2026-12-07T00:00:00Z'))
    expect(mail.subject).toContain('DARURAT')
    expect(mail.text).toContain('3x')
    expect(mail.html).not.toContain('<b>1.2.3.4</b>')
    expect(mail.html).toContain('&lt;x&gt;')
  })
})
