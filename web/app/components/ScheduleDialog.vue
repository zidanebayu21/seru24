<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { formatScheduleTime, fromLocalInputValue, parseClockInput, schedulePresets, toLocalInputValue } from '#shared/schedule-core'

// Pilihan waktu kirim terjadwal: pilihan cepat, tanggal dan jam, atau jam saja (hari ini bila belum lewat, selain itu besok).
// subject: nama file / "Pesan suara" bila yang dijadwalkan lampiran; progress: status unggah.
const props = defineProps<{ open: boolean; busy: boolean; error: string; subject?: string; progress?: string }>()
const emit = defineEmits<{ close: []; pick: [at: Date]; invalid: [message: string] }>()

const custom = ref('')
const clock = ref('')
// dihitung ulang tiap dialog dibuka agar "dalam 1 jam" dan "nanti malam" mengikuti waktu sekarang
const presets = computed(() => (props.open ? schedulePresets(new Date()) : []))

watch(() => props.open, (open) => {
  if (!open) return
  clock.value = ''
  custom.value = toLocalInputValue(schedulePresets(new Date())[0]!.at)
})

const pickCustom = () => {
  const at = fromLocalInputValue(custom.value)
  if (at) emit('pick', at)
  else emit('invalid', 'Pilih tanggal dan jam yang valid')
}
const pickClock = () => {
  const at = parseClockInput(clock.value, new Date())
  if (at) emit('pick', at)
  else emit('invalid', 'Tulis jam seperti 20.30')
}
</script>

<template>
  <div v-if="open" class="schedule-backdrop" @click.self="emit('close')" @keydown.esc="emit('close')">
    <div class="schedule-card" role="dialog" aria-modal="true" aria-labelledby="schedule-title">
      <h2 id="schedule-title">{{ subject ? 'Jadwalkan file' : 'Jadwalkan pesan' }}</h2>
      <p v-if="subject" class="schedule-file">{{ subject }}</p>
      <p class="muted">{{ subject ? 'File dienkripsi dan diunggah sekarang, dikirim pada waktunya.' : 'Pesan tetap terenkripsi; server hanya menyimpannya sampai waktu kirim.' }}</p>
      <div class="schedule-presets">
        <button v-for="preset in presets" :key="preset.label" type="button" :disabled="busy" @click="emit('pick', preset.at)">
          <strong>{{ preset.label }}</strong>
          <span class="muted">{{ formatScheduleTime(preset.at.toISOString(), new Date()) }}</span>
        </button>
      </div>
      <label for="schedule-custom">Pilih tanggal dan jam</label>
      <div class="row">
        <input id="schedule-custom" v-model="custom" type="datetime-local" class="grow">
        <button type="button" class="primary" :disabled="busy" @click="pickCustom">Jadwalkan</button>
      </div>
      <label for="schedule-clock">Atau ketik jam saja (mis. 20.30)</label>
      <div class="row">
        <input id="schedule-clock" v-model="clock" inputmode="numeric" placeholder="20.30" class="grow" @keydown.enter.prevent="pickClock">
        <button type="button" :disabled="busy" @click="pickClock">Atur</button>
      </div>
      <p v-if="progress" class="muted" role="status">{{ progress }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="button" class="ghost" :disabled="busy" @click="emit('close')">Batal</button>
    </div>
  </div>
</template>

<style scoped>
.schedule-backdrop { position: fixed; inset: 0; z-index: 40; display: grid; place-items: center; padding: 16px; background: color-mix(in srgb, var(--bg) 70%, transparent); backdrop-filter: blur(3px); }
.schedule-card { width: min(420px, 100%); display: grid; gap: 10px; padding: 20px; border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 18px 50px rgba(0, 0, 0, 0.25); }
.schedule-card h2 { margin: 0; font-size: 18px; }
.schedule-card p { margin: 0; font-size: 13px; }
.schedule-card .schedule-file { font-weight: 600; overflow-wrap: anywhere; }
.schedule-presets { display: grid; gap: 6px; }
.schedule-presets button { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 12px; text-align: left; }
.grow { flex: 1; min-width: 0; }
</style>
