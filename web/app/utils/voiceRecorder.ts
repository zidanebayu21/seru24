import { onBeforeUnmount, ref } from 'vue'
import type { VoiceRecording } from './voice'

/**
 * Perekam pesan suara untuk satu layar: status rekam, hitung mundur detik, batalkan, dan kirim hasilnya lewat onFile.
 * Dipakai bersama oleh halaman yang butuh merekam (mikrofon diminta saat start()).
 */
export const useVoiceRecorder = (onFile: (file: File) => Promise<void>, onError: (message: string) => void) => {
  const recording = ref(false)
  const seconds = ref(0)
  let recorder: VoiceRecording | null = null
  let ticker: ReturnType<typeof setInterval> | null = null

  const reset = () => {
    if (ticker) clearInterval(ticker)
    ticker = null
    recorder = null
    recording.value = false
    seconds.value = 0
  }

  const cancel = () => {
    recorder?.cancel()
    reset()
  }

  /** Hentikan rekaman dan kembalikan filenya tanpa mengirim (mis. untuk dijadwalkan). */
  const stop = async (): Promise<File | null> => {
    const current = recorder
    if (!current) return null
    reset()
    return current.stop()
  }

  const finish = async () => {
    const file = await stop()
    if (file) await onFile(file)
  }

  const start = async () => {
    try {
      const started = await startVoiceRecording(() => { void finish() })
      recorder = started
      recording.value = true
      ticker = setInterval(() => { seconds.value = Math.floor((Date.now() - started.startedAt) / 1000) }, 250)
    } catch {
      onError('Mikrofon tidak bisa dipakai. Izinkan akses mikrofon untuk situs ini di pengaturan browser.')
    }
  }

  onBeforeUnmount(cancel)
  return { recording, seconds, start, cancel, finish, stop }
}
