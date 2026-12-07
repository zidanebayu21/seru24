import type { H3Event } from 'h3'
import { clientIp } from './client-ip'
import { fileRpc, isMissingRpc } from './files'
import { escapeHtml, parseSmtpConfig, sendSmtpMail } from './smtp'

// Email peringatan DARURAT saja (bukan laporan rutin): dikirim ketika kejadian keamanan melonjak, mis. serangan
// tebak password ke satu akun (login_throttled) atau banjir permintaan yang ditolak penjaga /api.
// Penghitung di memori per instance (murah, tanpa tulis database per kejadian). Sebelum mengirim, server mengklaim
// kunci global di database (seru24_security_alert_claim) supaya satu jenis peringatan paling banyak sekali per jam
// walau banyak instance serverless. Rujukan: OWASP ASVS 4.0.3 V7.2.2, V11.1.4; NIST SP 800-61r2 §3.2 (deteksi dan
// pelaporan insiden); NIST SP 800-92 §4.

export const ALERT_WINDOW_MS = 5 * 60_000
export const ALERT_COOLDOWN_SECONDS = 3600

/** Jumlah kejadian dalam ALERT_WINDOW_MS (per instance) yang dianggap darurat. */
export const ALERT_THRESHOLDS: Record<string, number> = {
  // satu akun sudah 100x gagal login dalam 15 menit: hampir pasti serangan tebak password
  login_throttled: 1,
  // pola XSS/SQLi/traversal yang lolos validasi tetapi terdeteksi: tanda pemindaian otomatis
  security_input_detected: 50,
  security_input_blocked: 300,
  rate_limit_exceeded: 300,
}

const TITLES: Record<string, string> = {
  login_throttled: 'Serangan tebak password ke akun (login ditunda)',
  security_input_detected: 'Pola serangan (XSS/SQLi/traversal) terdeteksi berulang',
  security_input_blocked: 'Lonjakan permintaan berbahaya yang diblokir',
  rate_limit_exceeded: 'Lonjakan permintaan melewati batas laju',
}

interface Counter {
  windowStart: number
  count: number
  ips: Map<string, number>
  alerted: boolean
}

export interface AlertTrigger {
  code: string
  count: number
  topIps: Array<[string, number]>
}

const MAX_IPS_PER_COUNTER = 500
const counters = new Map<string, Counter>()

/**
 * Hitung satu kejadian. Mengembalikan pemicu tepat SEKALI per jendela, saat jumlahnya pertama kali mencapai ambang;
 * kejadian berikutnya di jendela yang sama tidak memicu lagi.
 */
export const recordSecurityEvent = (code: string, ip: string, now = Date.now()): AlertTrigger | null => {
  const threshold = ALERT_THRESHOLDS[code]
  if (!threshold) return null
  let counter = counters.get(code)
  if (!counter || now - counter.windowStart >= ALERT_WINDOW_MS) {
    counter = { windowStart: now, count: 0, ips: new Map(), alerted: false }
    counters.set(code, counter)
  }
  counter.count += 1
  if (counter.ips.has(ip) || counter.ips.size < MAX_IPS_PER_COUNTER) counter.ips.set(ip, (counter.ips.get(ip) ?? 0) + 1)
  if (counter.alerted || counter.count < threshold) return null
  counter.alerted = true
  const topIps = [...counter.ips].sort((a, b) => b[1] - a[1]).slice(0, 5)
  return { code, count: counter.count, topIps }
}

/** Isi email darurat; IP ditampilkan untuk penanganan insiden (pemblokiran), tanpa isi permintaan. */
export const buildSecurityAlertEmail = (trigger: AlertTrigger, now = new Date()) => {
  const title = TITLES[trigger.code] ?? trigger.code
  const when = now.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
  const minutes = ALERT_WINDOW_MS / 60_000
  const ipLines = trigger.topIps.map(([ip, count]) => `${ip} (${count}x)`)
  const text = [
    `[DARURAT] ${title}`,
    `Kejadian: ${trigger.code}, ${trigger.count}x dalam ${minutes} menit (satu instance server).`,
    `Waktu: ${when} WIB`,
    `IP terbanyak: ${ipLines.join(', ') || '-'}`,
    '',
    'Periksa seru24.system_logs (channel security / auth) untuk rinciannya.',
    `Peringatan jenis ini tidak dikirim lagi selama ${ALERT_COOLDOWN_SECONDS / 60} menit.`,
  ].join('\n')
  const html = `<h2 style="color:#b91c1c">[DARURAT] ${escapeHtml(title)}</h2>
<p>Kejadian <code>${escapeHtml(trigger.code)}</code>: <strong>${trigger.count}x</strong> dalam ${minutes} menit (satu instance server).</p>
<p>Waktu: ${escapeHtml(when)} WIB</p>
<p>IP terbanyak:</p><ul>${ipLines.map((line) => `<li>${escapeHtml(line)}</li>`).join('') || '<li>-</li>'}</ul>
<p>Periksa <code>seru24.system_logs</code> (channel security / auth) untuk rinciannya.
Peringatan jenis ini tidak dikirim lagi selama ${ALERT_COOLDOWN_SECONDS / 60} menit.</p>`
  return { subject: `[seru24 DARURAT] ${title}`, text, html }
}

/** Kunci global sekali per jam per jenis; bila migrasinya belum dijalankan, cukup kunci per instance (counter.alerted). */
const claimAlert = async (event: H3Event, code: string): Promise<boolean> => {
  try {
    return Boolean(await fileRpc<boolean>(event, 'seru24_security_alert_claim', {
      p_kind: code,
      p_cooldown_seconds: ALERT_COOLDOWN_SECONDS,
    }))
  } catch (error) {
    return isMissingRpc(error)
  }
}

/**
 * Dipanggil logSecurityEvent untuk setiap kejadian (sebelum penyaringan log). Mengirim email hanya saat ambang
 * tercapai; kegagalan kirim tidak pernah mengubah jawaban ke klien.
 */
export const noteSecurityEvent = async (event: H3Event, code: string): Promise<void> => {
  const trigger = recordSecurityEvent(code, clientIp(event) ?? 'unknown')
  if (!trigger) return
  const config = useRuntimeConfig(event)
  const smtp = String(config.smtpEnabled).toLowerCase() === 'false'
    ? null
    : parseSmtpConfig(config as unknown as Record<string, unknown>)
  if (!smtp) return
  try {
    if (!(await claimAlert(event, code))) return
    await sendSmtpMail(smtp, buildSecurityAlertEmail(trigger))
  } catch (error) {
    console.error(`[seru24] email darurat gagal dikirim: ${error instanceof Error ? error.message : String(error)}`)
  }
}
