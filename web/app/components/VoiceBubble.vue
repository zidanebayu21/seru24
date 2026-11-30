<script setup lang="ts">
// Pemutar pesan suara di gelembung: tombol putar/jeda, bar progres, dan waktu.
defineProps<{
  playing: boolean
  /** Persentase 0..100 untuk bar progres. */
  progress: number
  /** Teks waktu (durasi, posisi, atau "Memuat…"). */
  label: string
  disabled?: boolean
}>()
defineEmits<{ toggle: [] }>()
</script>

<template>
  <div class="voice">
    <button type="button" class="voice-btn" :disabled="disabled" :aria-label="playing ? 'Jeda' : 'Putar pesan suara'" @click="$emit('toggle')">
      <svg v-if="playing" viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
      <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
    </button>
    <div class="voice-track" aria-hidden="true"><div class="voice-fill" :style="{ width: progress + '%' }" /></div>
    <span class="voice-time">{{ label }}</span>
  </div>
</template>

<style scoped>
.voice { display: flex; align-items: center; gap: 10px; min-width: min(15rem, 60vw); }
.voice-btn { display: grid; place-items: center; flex: none; width: 36px; min-height: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: var(--accent-text); }
.voice-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 88%, #000); }
.voice-track { flex: 1; height: 4px; border-radius: 2px; overflow: hidden; background: color-mix(in srgb, var(--text) 15%, transparent); }
.voice-fill { height: 100%; background: var(--accent); transition: width 0.2s linear; }
.voice-time { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--muted); }
</style>
