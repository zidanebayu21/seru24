/**
 * Pemeriksaan hidup untuk monitor uptime (mis. UptimeRobot), tanpa login: 200 bila server dan database menjawab,
 * 503 bila database tidak menjawab. Halaman web biasa tetap 200 saat database mati, jadi monitor ke halaman itu tidak melihat
 * gangguan database. Respons hanya { ok }, tanpa detail internal (OWASP ASVS V7.4.1). Hasil di-cache 30 detik (lihat health.ts).
 * Kegagalan sengaja tidak dicatat ke system_logs: database yang mati tidak bisa ditulisi, dan monitor berkala akan membanjiri log.
 */
export default defineLoggedHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const client = serviceClient(event)
  const ok = client ? await cachedDatabaseAnswers(client) : false
  if (!ok) setResponseStatus(event, 503)
  return { ok }
}, { rejectedEvent: false })
