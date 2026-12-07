// Penjaga semua permintaan /api/* sebelum handler: header, cookie, path + metode, query, body.
// Plugin api-audit (hook "request") sudah berjalan lebih dulu, jadi permintaan yang ditolak di sini tetap tercatat.
// Rujukan: OWASP ASVS V5.1, V13.1.5, V14.5; RFC 9110; RFC 9112 §6.1.
export default defineEventHandler(async (event) => {
  if (event.path.startsWith('/api/')) await guardApiRequest(event)
})
