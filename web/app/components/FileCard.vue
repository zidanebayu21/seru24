<script setup lang="ts">
import { formatFileSize, type FileMessageBody } from '#shared/file-core'

// Kartu dokumen di gelembung pesan: ikon, nama, ukuran, tombol Unduh, dan progres unggah/unduh.
defineProps<{
  file: FileMessageBody
  /** Status yang sedang berjalan (mis. "Mengunggah 34%"); kosong bila tidak ada. */
  progress?: string
  /** 0..1 untuk bar progres; tidak ada = tanpa bar. */
  fraction?: number
  /** Belum terkirim: tombol unduh dinonaktifkan. */
  pending?: boolean
}>()
defineEmits<{ download: [] }>()
</script>

<template>
  <div class="file-card">
    <div class="doc row">
      <span class="doc-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>
      </span>
      <span class="doc-info">
        <strong class="doc-name">{{ file.name }}</strong>
        <span class="muted">{{ formatFileSize(file.size) }}</span>
      </span>
      <button type="button" class="doc-get" :disabled="Boolean(progress) || pending" @click="$emit('download')">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11" /><path d="M7 11l5 5 5-5" /><path d="M5 20h14" /></svg>
        Unduh
      </button>
    </div>
    <p v-if="progress" class="muted progress">{{ progress }}</p>
    <div v-if="progress && fraction !== undefined" class="meter" role="progressbar" :aria-valuenow="Math.round(fraction * 100)" aria-valuemin="0" aria-valuemax="100">
      <div class="meter-fill" :style="{ width: Math.round(fraction * 100) + '%' }" />
    </div>
  </div>
</template>

<style scoped>
.file-card { display: grid; gap: 4px; }
.doc { gap: 12px; align-items: center; min-width: min(16rem, 62vw); }
.doc-icon { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: 10px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.doc-info { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.doc-name { overflow-wrap: anywhere; font-size: 14px; font-weight: 600; }
.doc-get { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; padding: 4px 11px; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); font-size: 13px; font-weight: 600; }
.doc-get:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 22%, transparent); }
.progress { font-size: 12px; margin: 0; }
.meter { height: 4px; border-radius: 2px; overflow: hidden; background: var(--border); }
.meter-fill { height: 100%; background: var(--accent); transition: width 0.2s linear; }
</style>
