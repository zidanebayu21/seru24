/**
 * Keluar dari semua perangkat lain: refresh token sesi lain dicabut di Supabase Auth, sesi perangkat ini tetap.
 * Dipanggil halaman Perangkat setelah seru24_revoke_other_devices menandai perangkatnya dicabut.
 * OWASP ASVS V3.3.4 (pengguna bisa mengakhiri sesi lain), V3.3.1 (pencabutan di server).
 */
export default defineSecureHandler(async (event, payload) => {
  const user = await userFromToken(event, payload.access_token)
  const { error } = await requireServiceClient(event).auth.admin.signOut(String(payload.access_token), 'others')
  if (error) throw new Error(`Gagal mencabut sesi lain: ${error.message}`)
  await logAuthSuccess(event, 'logout_others', user.id, 'Keluar dari semua perangkat lain')
  return { ok: true }
}, { channel: 'auth' })
