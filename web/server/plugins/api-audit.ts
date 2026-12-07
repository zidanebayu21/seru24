// Audit /api/*: dipasang lewat hook Nitro supaya berjalan sebelum semua middleware penjaga (permintaan yang ditolak
// tetap tercatat) dan setelah jawaban terkirim (status akhir + durasi). Lihat server/utils/api-audit.ts.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    if (event.path.startsWith('/api/')) startApiAudit(event)
  })
  nitroApp.hooks.hook('afterResponse', (event) => {
    finishApiAudit(event)
  })
  nitroApp.hooks.hook('error', (error, { event }) => {
    if (event) finishApiAudit(event, (error as { statusCode?: number }).statusCode ?? 500)
  })
})
