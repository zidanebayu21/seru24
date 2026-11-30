<script setup lang="ts">
// Buat grup: pilih anggota lewat username persis (sama seperti chat 1-ke-1), group key dibuat di perangkat ini.
const name = ref('')
const query = ref('')
const members = ref<FoundUser[]>([])
const error = ref('')
const busy = ref(false)

const GROUP_ERRORS: Record<string, string> = {
  unavailable: 'Salah satu anggota tidak bisa ditambahkan (diblokir atau tidak aktif)',
  rate_limited: 'Terlalu sering membuat grup, coba lagi nanti',
  stale_key: 'Kunci salah satu anggota berubah, coba lagi',
}

const addMember = async () => {
  error.value = ''
  const username = query.value.trim().toLowerCase().replace(/^@/, '')
  if (!username) return
  busy.value = true
  try {
    const [user] = await rpc<FoundUser[]>('seru24_search_user', { p_username: username })
    if (!user) error.value = 'Pengguna tidak ditemukan'
    else if (!members.value.some((m) => m.id === user.id)) members.value.push(user)
    query.value = ''
  } catch {
    error.value = 'Pencarian gagal'
  } finally {
    busy.value = false
  }
}

const create = async () => {
  error.value = ''
  busy.value = true
  try {
    const res = await groups.createGroup(name.value, members.value.map((m) => m.id))
    if (res.ok && res.conversation_id) await navigateTo(`/grup/${res.conversation_id}`)
    else error.value = GROUP_ERRORS[res.code ?? ''] ?? 'Gagal membuat grup'
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Gagal membuat grup'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="page">
    <header class="top row">
      <NuxtLink to="/chats" class="back" aria-label="Kembali">←</NuxtLink>
      <h1 class="title">Grup baru</h1>
    </header>

    <label for="group-name-input" class="sr-only">Nama grup</label>
    <input id="group-name-input" v-model="name" placeholder="Nama grup" maxlength="100" autocomplete="off">

    <form class="row" @submit.prevent="addMember">
      <label for="group-member-input" class="sr-only">Tambah anggota</label>
      <input id="group-member-input" v-model="query" placeholder="Tambah anggota lewat username persis" maxlength="31" autocomplete="off">
      <button type="submit" :disabled="busy">Tambah</button>
    </form>

    <ul v-if="members.length" class="members">
      <li v-for="m in members" :key="m.id" class="row">
        <span class="grow">{{ m.display_name || `@${m.username}` }} <span class="muted">@{{ m.username }}</span></span>
        <button type="button" @click="members = members.filter((x) => x.id !== m.id)">Hapus</button>
      </li>
    </ul>
    <p v-else class="muted">Belum ada anggota. Tambahkan minimal satu orang.</p>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <button class="primary" type="button" :disabled="busy || !name.trim() || !members.length" @click="create">
      {{ busy ? 'Membuat…' : 'Buat grup' }}
    </button>
    <p class="muted">Isi pesan dan nama grup dienkripsi end-to-end; server tidak bisa membacanya.</p>
  </main>
</template>

<style scoped>
.page { max-width: 640px; margin: 0 auto; padding: 20px 16px 32px; display: grid; gap: 14px; }
.title { margin: 0; font-size: 24px; letter-spacing: -.03em; }
.back { font-size: 22px; text-decoration: none; color: inherit; }
.row input { flex: 1; }
.grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.members { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.members li { padding: 8px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
</style>
