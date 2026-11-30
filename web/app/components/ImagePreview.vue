<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { FileMessageBody } from '#shared/file-core'

// Pratinjau gambar di gelembung: baru diunduh dan didekripsi saat terlihat di layar, lalu URL blob dilepas saat ditutup.
// Hanya raster aman dan ukuran terbatas (isPreviewableImage); gagal = tidak tampil apa pun, tombol Unduh tetap ada.
const props = defineProps<{ file: FileMessageBody }>()

const root = ref<HTMLElement | null>(null)
const url = ref('')
const failed = ref(false)
let observer: IntersectionObserver | null = null
let started = false
let gone = false

const load = async () => {
  if (started) return
  started = true
  try {
    const blobUrl = await fetchImageUrl(props.file)
    if (gone) URL.revokeObjectURL(blobUrl)
    else url.value = blobUrl
  } catch {
    failed.value = true
  }
}

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined' || !root.value) {
    void load()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer?.disconnect()
      void load()
    }
  })
  observer.observe(root.value)
})

onBeforeUnmount(() => {
  gone = true
  observer?.disconnect()
  if (url.value) URL.revokeObjectURL(url.value)
})
</script>

<template>
  <div ref="root" class="image-preview">
    <a v-if="url" :href="url" target="_blank" rel="noopener noreferrer" :aria-label="`Buka gambar ${file.name}`">
      <img :src="url" :alt="file.name" loading="lazy">
    </a>
    <div v-else-if="!failed" class="image-skeleton" role="img" :aria-label="`Memuat gambar ${file.name}`" />
  </div>
</template>

<style scoped>
.image-preview { display: grid; }
.image-preview img { display: block; max-width: min(20rem, 100%); max-height: 18rem; border-radius: 10px; object-fit: contain; background: color-mix(in srgb, var(--text) 6%, transparent); }
.image-skeleton { width: min(16rem, 60vw); height: 9rem; border-radius: 10px; background: color-mix(in srgb, var(--text) 8%, transparent); }
</style>
