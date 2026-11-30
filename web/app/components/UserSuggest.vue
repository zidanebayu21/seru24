<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import type { FoundUser } from '#shared/chat-core'
import { SUGGEST_DEBOUNCE_MS, SUGGEST_LIMIT, createUserSuggest, withoutIds } from '#shared/user-search-core'

// Cari pengguna dengan saran yang mendekati (username atau nama), maksimal 50; kolom kosong menampilkan semua.
// Dipakai untuk memulai chat dan menambah anggota grup; pemakai hanya menerima pengguna yang dipilih lewat @pick.
const props = defineProps<{
  inputId: string
  placeholder: string
  /** Teks tombol di tiap baris, mis. "Chat" atau "Tambah". */
  actionLabel: string
  /** Pengguna yang disembunyikan (sudah dipilih / sudah jadi anggota). */
  exclude?: string[]
  busy?: boolean
}>()
const emit = defineEmits<{ pick: [user: FoundUser] }>()

const suggest = createUserSuggest(rpc)
const query = ref('')
const results = ref<FoundUser[]>([])
const open = ref(false)
const loading = ref(false)
const failed = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

const load = async () => {
  loading.value = true
  failed.value = false
  try {
    const rows = await suggest.search(query.value)
    if (rows) results.value = rows
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

const show = () => {
  open.value = true
  void load()
}

const onInput = () => {
  open.value = true
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void load(), SUGGEST_DEBOUNCE_MS)
}

const close = () => {
  open.value = false
  suggest.cancel()
}

const choose = (user: FoundUser) => emit('pick', user)

const visible = () => withoutIds(results.value, props.exclude ?? [])

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  suggest.cancel()
})
</script>

<template>
  <div class="suggest" @keydown.esc="close">
    <label :for="inputId" class="sr-only">{{ placeholder }}</label>
    <input
      :id="inputId"
      v-model="query"
      :placeholder="placeholder"
      maxlength="31"
      autocomplete="off"
      role="combobox"
      :aria-expanded="open"
      :aria-controls="`${inputId}-list`"
      @focus="show"
      @input="onInput"
    >
    <div v-if="open" :id="`${inputId}-list`" class="suggest-panel" role="listbox" :aria-busy="loading">
      <p v-if="failed" class="muted note" role="alert">Pencarian gagal. Coba lagi.</p>
      <p v-else-if="loading && !results.length" class="muted note">Mencari…</p>
      <p v-else-if="!visible().length" class="muted note">Tidak ada pengguna yang cocok.</p>
      <ul v-else class="suggest-list">
        <li v-for="user in visible()" :key="user.id" class="suggest-row">
          <span class="suggest-who">
            <strong>{{ user.display_name || `@${user.username}` }}</strong>
            <span class="muted">@{{ user.username }}</span>
          </span>
          <button type="button" class="primary" :disabled="busy" @click="choose(user)">{{ actionLabel }}</button>
        </li>
      </ul>
      <p v-if="results.length >= SUGGEST_LIMIT" class="muted note">Menampilkan {{ SUGGEST_LIMIT }} pengguna pertama. Ketik untuk mempersempit.</p>
      <button type="button" class="ghost close" @click="close">Tutup</button>
    </div>
  </div>
</template>

<style scoped>
.suggest { display: grid; gap: 6px; }
.suggest-panel { display: grid; gap: 4px; padding: 6px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
.suggest-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; max-height: 40vh; overflow-y: auto; }
.suggest-row { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 10px; }
.suggest-row:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }
.suggest-who { flex: 1; min-width: 0; display: grid; }
.suggest-who strong, .suggest-who span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { margin: 0; padding: 6px 8px; font-size: 13px; }
.close { justify-self: end; font-size: 13px; }
</style>
