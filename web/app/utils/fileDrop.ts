import { onBeforeUnmount, onMounted, ref } from 'vue'

interface FileDropOptions {
  /** false = sedang tidak bisa mengirim file (mis. merekam); overlay tidak tampil dan drop ditolak. */
  canSend: () => boolean
  onFiles: (files: File[]) => Promise<void>
  onBlocked: () => void
}

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')

/** File saja; folder yang diseret dilewati karena tidak bisa dikirim sebagai dokumen. */
const droppedFiles = (event: DragEvent): File[] =>
  Array.from(event.dataTransfer?.items ?? [])
    .filter((item) => item.kind === 'file' && !item.webkitGetAsEntry?.()?.isDirectory)
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)

/** Seret-lepas file ke halaman chat. Listener di seluruh jendela supaya file yang terlepas di luar area chat tidak membuka tab baru. */
export const useFileDrop = ({ canSend, onFiles, onBlocked }: FileDropOptions) => {
  const dragging = ref(false)
  let depth = 0

  const enter = (event: DragEvent) => {
    if (!hasFiles(event)) return
    depth += 1
    dragging.value = canSend()
  }
  const leave = (event: DragEvent) => {
    if (!hasFiles(event)) return
    depth = Math.max(0, depth - 1)
    if (depth === 0) dragging.value = false
  }
  const over = (event: DragEvent) => {
    if (hasFiles(event)) event.preventDefault()
  }
  const drop = async (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    depth = 0
    dragging.value = false
    if (!canSend()) return onBlocked()
    await onFiles(droppedFiles(event))
  }

  onMounted(() => {
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('dragenter', enter)
    window.removeEventListener('dragleave', leave)
    window.removeEventListener('dragover', over)
    window.removeEventListener('drop', drop)
  })
  return { dragging }
}
