<script setup lang="ts">
// Gabung lewat link undangan: token ada di fragment (#token) agar tidak ikut tercatat di log server/proxy.
// Setelah mengajukan, admin online yang membungkus group key untuk akun ini.
const state = ref<'idle' | 'busy' | 'pending' | 'member' | 'error'>('idle')
const error = ref('')
const conversationId = ref('')

const JOIN_ERRORS: Record<string, string> = {
  invalid_invite: 'Link undangan tidak valid, kedaluwarsa, atau sudah dicabut',
  rejected: 'Permintaan bergabung ditolak admin grup',
  group_full: 'Grup sudah penuh',
  rate_limited: 'Terlalu banyak percobaan, coba lagi nanti',
  device_not_registered: 'Perangkat belum terdaftar, login ulang',
}

const join = async () => {
  const token = window.location.hash.slice(1)
  state.value = 'busy'
  error.value = ''
  try {
    const res = await groups.joinViaInvite(token)
    if (res.ok) {
      conversationId.value = res.conversation_id ?? ''
      state.value = 'pending'
    } else if (res.code === 'already_member') {
      state.value = 'member'
    } else {
      error.value = JOIN_ERRORS[res.code ?? ''] ?? 'Gagal bergabung'
      state.value = 'error'
    }
  } catch {
    error.value = 'Gagal bergabung'
    state.value = 'error'
  }
}
</script>

<template>
  <main class="page">
    <h1 class="title">Undangan grup</h1>
    <template v-if="state === 'pending'">
      <p>Permintaan terkirim. Anda akan masuk setelah admin grup menyetujui.</p>
      <NuxtLink to="/chats" class="muted">Kembali ke daftar chat</NuxtLink>
    </template>
    <template v-else-if="state === 'member'">
      <p>Anda sudah menjadi anggota grup ini.</p>
      <NuxtLink to="/chats" class="muted">Kembali ke daftar chat</NuxtLink>
    </template>
    <template v-else>
      <p>Anda diundang bergabung ke sebuah grup chat terenkripsi.</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button class="primary" type="button" :disabled="state === 'busy'" @click="join">
        {{ state === 'busy' ? 'Mengirim…' : 'Minta bergabung' }}
      </button>
    </template>
  </main>
</template>

<style scoped>
.page { max-width: 480px; margin: 0 auto; padding: 32px 16px; display: grid; gap: 14px; }
.title { margin: 0; font-size: 24px; letter-spacing: -.03em; }
</style>
