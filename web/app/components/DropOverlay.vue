<script setup lang="ts">
// Penanda "lepaskan untuk mengirim" saat file diseret ke halaman chat.
defineProps<{ target: string }>()
</script>

<template>
  <div class="drop" aria-hidden="true">
    <div class="drop-card">
      <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4" /><path d="M7 9l5-5 5 5" /><path d="M5 20h14" /></svg>
      <strong>Lepaskan untuk mengirim</strong>
      <span class="muted">ke {{ target }} · maks 50 MB per file</span>
    </div>
  </div>
</template>

<style scoped>
.drop { position: fixed; inset: 0; z-index: 30; display: grid; place-items: center; background: color-mix(in srgb, var(--bg) 80%, transparent); backdrop-filter: blur(3px); pointer-events: none; }
.drop-card { display: grid; justify-items: center; gap: 6px; padding: 34px 52px; border: 2px dashed var(--accent); border-radius: 22px; background: var(--surface); color: var(--accent); }
.drop-card strong { color: var(--text); font-size: 17px; }
</style>
