import { onBeforeUnmount, reactive } from 'vue'
import { formatClockSeconds, voiceSecondsFromName, type FileMessageBody } from '#shared/file-core'

interface Player {
  state: 'idle' | 'loading' | 'playing' | 'paused'
  current: number
}

/** Pemutar pesan suara: satu yang bermain pada satu waktu, audio didekripsi sekali lalu dipakai ulang. */
export const useVoicePlayer = (onError: (message: string) => void) => {
  const players = reactive<Record<string, Player>>({})
  const audios = new Map<string, { audio: HTMLAudioElement; url: string }>()

  const stateOf = (key: string): Player => (players[key] ??= { state: 'idle', current: 0 })

  const label = (key: string, file: FileMessageBody) => {
    const player = stateOf(key)
    if (player.state === 'loading') return 'Memuat…'
    return formatClockSeconds(player.state === 'idle' ? (voiceSecondsFromName(file.name) ?? 0) : player.current)
  }

  const progress = (key: string, file: FileMessageBody) => {
    const total = voiceSecondsFromName(file.name)
    return total ? Math.min(100, (stateOf(key).current / total) * 100) : 0
  }

  const pauseOthers = (exceptKey: string) => {
    for (const [key, { audio }] of audios) if (key !== exceptKey && !audio.paused) audio.pause()
  }

  const toggle = async (key: string, file: FileMessageBody) => {
    const player = stateOf(key)
    if (player.state === 'loading') return
    let entry = audios.get(key)
    if (!entry) {
      player.state = 'loading'
      try {
        const url = await fetchAudioUrl(file)
        const audio = new Audio(url)
        audio.addEventListener('timeupdate', () => { player.current = audio.currentTime })
        audio.addEventListener('play', () => { player.state = 'playing' })
        audio.addEventListener('pause', () => { if (!audio.ended) player.state = 'paused' })
        audio.addEventListener('ended', () => { player.state = 'idle'; player.current = 0 })
        entry = { audio, url }
        audios.set(key, entry)
      } catch {
        player.state = 'idle'
        onError('Pesan suara gagal dimuat')
        return
      }
    }
    if (entry.audio.paused) {
      pauseOthers(key)
      await entry.audio.play().catch(() => { player.state = 'idle' })
    } else {
      entry.audio.pause()
    }
  }

  const release = () => {
    for (const { audio, url } of audios.values()) {
      audio.pause()
      URL.revokeObjectURL(url)
    }
    audios.clear()
  }

  onBeforeUnmount(release)
  return { stateOf, label, progress, toggle, release }
}
