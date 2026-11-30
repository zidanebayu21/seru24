const PUBLIC_PAGES = new Set(['/login', '/register', '/lupa-password'])
// halaman tautan email: dibuka apa adanya, sesi yang sedang aktif tidak memengaruhi
const OPEN_PAGES = new Set(['/reset-password'])

// Link undangan grup (/grup/gabung#token) disimpan sementara (sessionStorage, hilang saat tab ditutup) selama login,
// karena fragment ikut hilang saat dialihkan. Hanya path ini yang boleh dipulihkan, supaya tidak jadi open redirect
// (OWASP ASVS V5.1.5).
const PENDING_INVITE_KEY = 'seru24:after-login'
const INVITE_PATH = '/grup/gabung'

const rememberInvite = (fullPath: string) => {
  try {
    sessionStorage.setItem(PENDING_INVITE_KEY, fullPath)
  } catch {
    // penyimpanan tidak tersedia: undangan harus dibuka lagi setelah login
  }
}

const takeInvite = (): string | null => {
  try {
    const saved = sessionStorage.getItem(PENDING_INVITE_KEY)
    sessionStorage.removeItem(PENDING_INVITE_KEY)
    return saved && saved.startsWith(`${INVITE_PATH}#`) ? saved : null
  } catch {
    return null
  }
}

export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server || OPEN_PAGES.has(to.path)) return

  const token = await getAccessToken()
  if (!token) {
    if (to.path === INVITE_PATH && to.hash.length > 1) rememberInvite(to.fullPath)
    return PUBLIC_PAGES.has(to.path) ? undefined : navigateTo('/login')
  }

  if (account.status === 'unknown') {
    try {
      await bootstrapAccount(false)
    } catch {
      await signOut()
      return navigateTo('/login')
    }
  }

  // Kunci chat tidak ada di perangkat ini dan password tidak lagi di memori: minta login ulang
  if (account.status === 'locked') {
    await signOut()
    return navigateTo('/login?relogin=1')
  }
  if (to.path === '/' || PUBLIC_PAGES.has(to.path)) {
    return navigateTo(takeInvite() ?? '/chats')
  }
})
