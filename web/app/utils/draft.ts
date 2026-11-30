import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import { createDraftKeeper, type DraftStore } from '#shared/draft-core'

// sessionStorage: draf bertahan saat pindah halaman / muat ulang, hilang saat tab ditutup (tidak tertinggal di disk)
const sessionDrafts: DraftStore = {
  get: (name) => sessionStorage.getItem(name),
  set: (name, value) => (value ? sessionStorage.setItem(name, value) : sessionStorage.removeItem(name)),
}

/** Draf pesan untuk satu percakapan: dipulihkan saat halaman dibuka, disimpan saat diketik dan saat ditutup. */
export const keepDraft = (conversationId: string, draft: Ref<string>) => {
  const keeper = createDraftKeeper(sessionDrafts, conversationId)
  onMounted(async () => {
    const saved = await keeper.load()
    if (saved && !draft.value) draft.value = saved
  })
  watch(draft, (text) => keeper.save(text))
  onBeforeUnmount(() => void keeper.flush())
}
