// Mulai/berhenti mendengar pesan masuk untuk notifikasi desktop mengikuti status akun.
export default defineNuxtPlugin(() => {
  const router = useRouter()
  initNotifications()

  watch(
    () => account.status,
    (status) => {
      if (status === 'ready') {
        startNotifications(() => router.currentRoute.value.path, (path) => router.push(path))
      } else {
        stopNotifications()
      }
    },
    { immediate: true },
  )
})
