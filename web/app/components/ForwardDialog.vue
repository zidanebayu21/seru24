<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  MAX_FORWARD_TARGETS,
  filterDestinations,
  forwardToAll,
  type Destination,
  type ForwardOutcome,
  type ForwardPayload,
} from '#shared/forward-core'

// Teruskan satu pesan (teks atau file) ke satu atau beberapa percakapan; maksimal MAX_FORWARD_TARGETS tujuan.
const props = defineProps<{ open: boolean; payload: ForwardPayload | null }>()
const emit = defineEmits<{ close: [] }>()

const destinations = ref<Destination[]>([])
const selected = ref<string[]>([])
const query = ref('')
const loading = ref(false)
const sending = ref(false)
const status = ref('')
const error = ref('')
const outcomes = ref<ForwardOutcome[]>([])

const visible = computed(() => filterDestinations(destinations.value, query.value))
const preview = computed(() => {
  if (!props.payload) return ''
  return 'text' in props.payload ? props.payload.text.slice(0, 140) : `📎 ${props.payload.file.name}`
})

watch(() => props.open, async (open) => {
  if (!open) return
  query.value = ''
  selected.value = []
  outcomes.value = []
  status.value = ''
  error.value = ''
  loading.value = true
  try {
    destinations.value = await listDestinations()
  } catch {
    error.value = 'Daftar tujuan gagal dimuat'
  } finally {
    loading.value = false
  }
})

const toggle = (id: string) => {
  if (selected.value.includes(id)) selected.value = selected.value.filter((x) => x !== id)
  else if (selected.value.length < MAX_FORWARD_TARGETS) selected.value = [...selected.value, id]
}

const send = async () => {
  if (!props.payload || sending.value || selected.value.length === 0) return
  sending.value = true
  error.value = ''
  const chosen = destinations.value.filter((d) => selected.value.includes(d.conversationId))
  outcomes.value = await forwardToAll(forwarder, chosen, props.payload, (text) => { status.value = text })
  status.value = ''
  sending.value = false
}

const done = computed(() => outcomes.value.length > 0)
</script>

<template>
  <div v-if="open" class="fwd-backdrop" @click.self="!sending && emit('close')" @keydown.esc="!sending && emit('close')">
    <div class="fwd-card" role="dialog" aria-modal="true" aria-labelledby="fwd-title">
      <h2 id="fwd-title">Teruskan pesan</h2>
      <p class="muted preview">{{ preview }}</p>

      <template v-if="!done">
        <label for="fwd-search" class="sr-only">Cari tujuan</label>
        <input id="fwd-search" v-model="query" placeholder="Cari chat atau grup" autocomplete="off" :disabled="sending">
        <p v-if="loading" class="muted">Memuat…</p>
        <p v-else-if="!visible.length" class="muted">Tidak ada tujuan yang cocok.</p>
        <ul v-else class="fwd-list">
          <li v-for="d in visible" :key="d.conversationId">
            <label class="fwd-row">
              <input
                type="checkbox"
                :checked="selected.includes(d.conversationId)"
                :disabled="sending || (!selected.includes(d.conversationId) && selected.length >= MAX_FORWARD_TARGETS)"
                @change="toggle(d.conversationId)"
              >
              <span class="grow">{{ d.label }}</span>
              <span class="muted">{{ d.kind === 'group' ? 'Grup' : 'Chat' }}</span>
            </label>
          </li>
        </ul>
        <p class="muted note">Pilih sampai {{ MAX_FORWARD_TARGETS }} tujuan. Tetap terenkripsi dengan kunci tiap tujuan.</p>
        <p v-if="status" class="muted" role="status">{{ status }}</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <div class="row">
          <button type="button" class="ghost" :disabled="sending" @click="emit('close')">Batal</button>
          <span class="grow" />
          <button type="button" class="primary" :disabled="sending || !selected.length" @click="send">
            {{ sending ? 'Mengirim…' : `Kirim${selected.length ? ` (${selected.length})` : ''}` }}
          </button>
        </div>
      </template>

      <template v-else>
        <ul class="fwd-list" aria-label="Hasil pengiriman">
          <li v-for="o in outcomes" :key="o.destination.conversationId" class="fwd-row">
            <span class="grow">{{ o.destination.label }}</span>
            <span :class="o.ok ? 'ok' : 'error'">{{ o.ok ? '✓ Terkirim' : `✕ ${o.message}` }}</span>
          </li>
        </ul>
        <div class="row"><span class="grow" /><button type="button" class="primary" @click="emit('close')">Selesai</button></div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.fwd-backdrop { position: fixed; inset: 0; z-index: 40; display: grid; place-items: center; padding: 16px; background: color-mix(in srgb, var(--bg) 70%, transparent); backdrop-filter: blur(3px); }
.fwd-card { width: min(440px, 100%); max-height: 86dvh; display: grid; gap: 10px; padding: 20px; border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 18px 50px rgba(0, 0, 0, 0.25); grid-template-rows: auto auto auto minmax(0, 1fr) auto; overflow: hidden; }
.fwd-card h2 { margin: 0; font-size: 18px; }
.preview { margin: 0; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { margin: 0; font-size: 12px; }
.fwd-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; overflow-y: auto; min-height: 0; }
.fwd-row { display: flex; align-items: center; gap: 10px; padding: 8px 6px; border-radius: 10px; cursor: pointer; }
.fwd-row:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }
.grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ok { color: var(--accent); }
</style>
