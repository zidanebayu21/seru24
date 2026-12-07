<script setup lang="ts">
import { deviceTitle, formatLastSeen, type DeviceRow } from '#shared/device-core'

const list = ref<DeviceRow[]>([])
const loading = ref(true)
const busyId = ref('')
const error = ref('')
const notice = ref('')

const others = computed(() => list.value.filter((device) => !device.current))

// pesan dari device-core (Error biasa) atau dari server (statusMessage)
const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : errorMessage(e, fallback))

const load = async () => {
  error.value = ''
  try {
    list.value = await devices.list()
  } catch (e) {
    error.value = messageOf(e, 'Gagal memuat daftar perangkat.')
  } finally {
    loading.value = false
  }
}

const run = async (id: string, action: () => Promise<string>) => {
  busyId.value = id
  error.value = ''
  notice.value = ''
  try {
    notice.value = await action()
    await load()
  } catch (e) {
    error.value = messageOf(e, 'Gagal mencabut perangkat.')
  } finally {
    busyId.value = ''
  }
}

const revoke = (device: DeviceRow) => {
  if (!window.confirm(`Keluarkan ${deviceTitle(device)}? Perangkat itu harus login ulang dengan password.`)) return
  void run(device.id, async () => {
    await devices.revoke(device.id)
    return `${deviceTitle(device)} sudah dikeluarkan.`
  })
}

const revokeOthers = () => {
  if (!window.confirm('Keluar dari semua perangkat lain? Perangkat ini tetap masuk.')) return
  void run('others', async () => `${await devices.revokeOthers()} perangkat lain sudah dikeluarkan.`)
}

onMounted(load)
</script>

<template>
  <AuthCard title="Perangkat saya" :subtitle="`@${account.me?.username ?? ''}`">
    <p class="muted">
      Perangkat yang sedang masuk ke akunmu. Keluarkan perangkat yang tidak kamu kenali, lalu ganti password.
    </p>
    <p v-if="loading" class="muted" aria-busy="true">Memuat…</p>
    <ul v-else class="devices">
      <li v-for="device in list" :key="device.id" :class="{ current: device.current }">
        <div class="info">
          <strong>{{ deviceTitle(device) }}</strong>
          <span class="muted">
            <template v-if="device.current">Perangkat ini</template>
            <template v-else>{{ formatLastSeen(device.last_seen_at, new Date()) }}</template>
            · masuk sejak {{ new Date(device.first_seen_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) }}
          </span>
        </div>
        <button
          v-if="!device.current"
          type="button"
          class="danger"
          :disabled="Boolean(busyId)"
          @click="revoke(device)"
        >
          {{ busyId === device.id ? 'Memproses…' : 'Keluarkan' }}
        </button>
      </li>
    </ul>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <button v-if="others.length" type="button" class="danger" :disabled="Boolean(busyId)" @click="revokeOthers">
      {{ busyId === 'others' ? 'Memproses…' : 'Keluar dari semua perangkat lain' }}
    </button>
    <p class="muted"><NuxtLink to="/chats">Kembali ke chat</NuxtLink></p>
  </AuthCard>
</template>

<style scoped>
.devices { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.devices li { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; }
.devices li.current { border-color: var(--accent); }
.info { flex: 1; min-width: 0; display: grid; gap: 2px; }
.info strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
