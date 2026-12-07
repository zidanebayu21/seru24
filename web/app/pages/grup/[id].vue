<script setup lang="ts">
// Chat grup E2EE. Logika pesan (cache, pesan lama, balas, hapus, pin) ada di shared/group-chat-core.ts;
// group key dibuka di perangkat ini (shared/group-core.ts) dan selalu dicek dengan key_check.
import { MAX_TEXT_LENGTH } from '#shared/crypto'
import { createTransferMeter, formatClockSeconds, isPreviewableImage, isVoiceFile, safeFileName, splitByFileLimit } from '#shared/file-core'
import { SCHEDULE_ERRORS, formatScheduleTime, scheduledFailureText, validateScheduleTime } from '#shared/schedule-core'
import { CHAT_PREFETCH_OFFSET, bubbleStatus, formatClock, formatDayLabel, formatTime, isSameDay, replySnippet } from '#shared/chat-core'
import { searchMessages } from '#shared/search-core'
import { EMPTY_GROUP_PRESENCE, createGroupPresence, groupPresenceLabel, type GroupPresence } from '#shared/group-presence-core'
import { MAX_PINS } from '#shared/pin-core'
import type { ForwardPayload } from '#shared/forward-core'

const route = useRoute()
const id = String(route.params.id)

const group = ref<GroupSummary | null>(null)
const title = ref('Grup')
const members = ref<GroupMember[]>([])
/** Anggota yang kunci keamanannya berubah dari yang pertama kali dilihat (TOFU). */
const changedKeys = ref<string[]>([])
/** Anggota lain yang online / mengetik (channel conv:<id>); bisa dimatikan lewat NUXT_PUBLIC_REALTIME_PRESENCE=false. */
const presenceState = ref<GroupPresence>(EMPTY_GROUP_PRESENCE)
let presence: ReturnType<typeof createGroupPresence> | null = null
let closed = false
const requests = ref<Array<{ user_id: string; username: string; display_name: string }>>([])
const snap = shallowRef<GroupChatSnapshot>({ lines: [], pins: [], pinKeys: [], pinFull: false, hasOlder: false, loadingOlder: false, ready: false, scheduled: [], readSeq: 0 })
const draft = ref('')
keepDraft(id, draft)
const replyingTo = ref<GroupLine | null>(null)
const error = ref('')
const info = ref('')
const busy = ref(false)
const panel = ref(false)
const pinsOpen = ref(false)
const newName = ref('')
const inviteLink = ref('')
const reportTarget = ref('')
const reportReason = ref('')
const scroller = ref<HTMLElement | null>(null)
const flashKey = ref('')

const isAdmin = computed(() => group.value?.role === 'owner' || group.value?.role === 'admin')
const isOwner = computed(() => group.value?.role === 'owner')

const REPORT_REASONS = [
  { value: 'spam', label: 'Spam' },
  { value: 'abuse', label: 'Pelecehan' },
  { value: 'scam', label: 'Penipuan' },
  { value: 'other', label: 'Lainnya' },
]

const GROUP_ERRORS: Record<string, string> = {
  forbidden: 'Anda tidak punya izin untuk aksi ini',
  not_member: 'Anda bukan anggota grup ini',
  epoch_conflict: 'Kunci grup baru saja berubah, coba lagi',
  stale_key: 'Kunci salah satu anggota berubah, coba lagi',
  unavailable: 'Pengguna tidak bisa ditambahkan (diblokir atau tidak aktif)',
  already_member: 'Pengguna sudah menjadi anggota',
  group_full: 'Grup sudah penuh',
  owner_must_transfer: 'Pindahkan kepemilikan ke anggota lain sebelum keluar',
  member_mismatch: 'Daftar anggota berubah, coba lagi',
  rate_limited: 'Terlalu sering, coba lagi nanti',
}
const explain = (res: GroupResult, fallback: string) => GROUP_ERRORS[res.code ?? ''] ?? fallback

const chat = openGroupChat(id, {
  current: () => group.value?.key_epoch ?? 0,
  refresh: async () => {
    await loadInfo()
    return group.value?.key_epoch ?? 0
  },
})
const stopSnapshot = chat.subscribe((s) => { snap.value = s })

const lines = computed(() => snap.value.lines)

// ---- tampilan pesan ----
const dayLabelAt = (index: number): string => {
  const current = lines.value[index]
  const previous = lines.value[index - 1]
  if (!current || (previous && isSameDay(previous.createdAt, current.createdAt))) return ''
  return formatDayLabel(current.createdAt)
}
/** Pesan beruntun dari pengirim yang sama di hari yang sama dirapatkan. */
const isTight = (index: number): boolean => {
  const current = lines.value[index]
  const previous = lines.value[index - 1]
  return Boolean(current && previous && current.senderId === previous.senderId && isSameDay(previous.createdAt, current.createdAt))
}
const showSender = (index: number) => {
  const current = lines.value[index]
  return Boolean(current && !current.mine && !isTight(index))
}
const status = (l: GroupLine) => {
  // ✓✓ bila semua anggota yang mengizinkan tanda baca sudah membaca
  const result = bubbleStatus(l, snap.value.readSeq)
  return l.pending || l.failed ? result : { ...result, text: formatClock(l.createdAt) }
}

const scrollToBottom = async () => {
  await nextTick()
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight })
}
const nearBottom = () => {
  const el = scroller.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 160
}

const loadOlder = async () => {
  const el = scroller.value
  const prevHeight = el?.scrollHeight ?? 0
  const prevTop = el?.scrollTop ?? 0
  await chat.loadOlder()
  await nextTick()
  if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight)
}
const onMessagesScroll = () => {
  const el = scroller.value
  if (!el || !snap.value.hasOlder || snap.value.loadingOlder) return
  const items = el.querySelectorAll<HTMLElement>('.bubble')
  if (items.length === 0) return
  const anchor = items[Math.min(CHAT_PREFETCH_OFFSET, items.length - 1)]!
  if (anchor.getBoundingClientRect().bottom >= el.getBoundingClientRect().top) void loadOlder()
}

// ---- memuat data ----
const loadInfo = async () => {
  group.value = await groups.getGroup(id)
  title.value = (await groups.groupName(group.value)) ?? 'Grup (kunci tidak tersedia)'
  members.value = await groups.getMembers(id)
  await chat.setMembers(members.value)
  changedKeys.value = await groups.changedMemberKeys(id).catch(() => [])
  requests.value = isAdmin.value ? await groups.listJoinRequests(id) : []
}

const load = async () => {
  // cache pesan (dan kunci grup di perangkat) tampil tanpa menunggu info grup dari jaringan
  const info = loadInfo().catch(() => { error.value = 'Gagal memuat grup' })
  try {
    await chat.init()
    await scrollToBottom()
  } catch {
    error.value = 'Gagal memuat grup'
  }
  await info
}

let resyncing = false
const resync = async () => {
  if (resyncing || !group.value) return
  resyncing = true
  try {
    await loadInfo()
    await chat.resync()
  } catch {
    // tetap tampil dari cache; dicoba lagi saat tab terlihat atau koneksi kembali
  } finally {
    resyncing = false
  }
}
const onVisible = () => {
  if (document.visibilityState === 'visible') void resync()
}

const stopInbox = onInbox(async (event, payload) => {
  if (payload.conversation_id !== id) return
  if (event === 'group_update') {
    await loadInfo().catch(() => undefined)
    await chat.resync().catch(() => undefined)
    return
  }
  const stick = nearBottom()
  if (event === 'message_new' && typeof payload.sender_id === 'string') presence?.clearTyping(payload.sender_id)
  await chat.onRealtime(event, payload)
  if (event === 'message_new' && stick) await scrollToBottom()
})

const startPresence = () => {
  const myId = account.me?.id
  if (!myId || !useRuntimeConfig().public.realtimePresence) return
  ensureSupabase().then((client) => {
    if (!closed) presence = createGroupPresence(client, id, myId, (state) => { presenceState.value = state })
  }, () => undefined)
}

onMounted(() => {
  void load()
  startPresence()
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', resync)
  syncOnline()
  window.addEventListener('online', syncOnline)
  window.addEventListener('offline', syncOnline)
})
onBeforeUnmount(() => {
  closed = true
  presence?.close()
  stopInbox()
  stopSnapshot()
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('online', resync)
  window.removeEventListener('online', syncOnline)
  window.removeEventListener('offline', syncOnline)
})

// ---- kirim, balas, hapus ----
const send = async () => {
  const text = draft.value.trim()
  if (!text || !group.value) return
  error.value = ''
  const replyTo = replyingTo.value?.id ?? null
  draft.value = ''
  replyingTo.value = null
  const sending = chat.send(text, replyTo)
  await scrollToBottom()
  await sending
  await scrollToBottom()
}

// ---- pesan suara: web merekam dan memutar ----
const voicePlayer = useVoicePlayer((message) => { error.value = message })
const recorder = useVoiceRecorder((file) => sendPickedFiles([file], '🎤 Pesan suara'), (message) => { error.value = message })
const canRecord = computed(() => canRecordVoice() && online.value && Boolean(group.value))

// ---- seret-lepas file ----
const { dragging } = useFileDrop({
  canSend: () => !recorder.recording.value && online.value && Boolean(group.value),
  onFiles: (files) => sendPickedFiles(files),
  onBlocked: () => { error.value = 'File tidak bisa dikirim sekarang (offline atau sedang merekam)' },
})

// ---- pesan terjadwal ----
const scheduleOpen = ref(false)
const scheduleBusy = ref(false)
const scheduleError = ref('')
/** Dokumen / pesan suara yang akan dijadwalkan; null = jadwalkan teks di kotak tulis. */
const scheduleAttachment = ref<{ file: File; label: string } | null>(null)
const scheduleProgress = ref('')
const scheduleFileInput = ref<HTMLInputElement | null>(null)

const openSchedule = (attachment: { file: File; label: string } | null = null) => {
  if ((!attachment && !draft.value.trim()) || scheduleBusy.value || !group.value) return
  scheduleAttachment.value = attachment
  scheduleProgress.value = ''
  scheduleError.value = ''
  scheduleOpen.value = true
}

const closeSchedule = () => {
  if (scheduleBusy.value) return
  scheduleOpen.value = false
  scheduleAttachment.value = null
}

/** Tombol jadwal saat kotak tulis kosong: pilih satu dokumen untuk dijadwalkan. */
const onScheduleFilePicked = (event: Event) => {
  const input = event.target as HTMLInputElement
  const [file] = Array.from(input.files ?? [])
  input.value = ''
  if (!file) return
  const { allowed, message } = splitByFileLimit([file])
  if (message) window.alert(message)
  if (allowed[0]) openSchedule({ file: allowed[0], label: `📎 ${safeFileName(allowed[0].name)}` })
}

const scheduleRecording = async () => {
  const file = await recorder.stop()
  if (file) openSchedule({ file, label: '🎤 Pesan suara' })
}

const confirmSchedule = async (at: Date) => {
  if (scheduleBusy.value) return
  const problem = validateScheduleTime(at, new Date())
  if (problem) {
    scheduleError.value = SCHEDULE_ERRORS[problem] ?? ''
    return
  }
  const attachment = scheduleAttachment.value
  const replyTo = replyingTo.value?.id ?? null
  scheduleBusy.value = true
  scheduleError.value = ''
  try {
    const meter = createTransferMeter('Mengunggah')
    const result = attachment
      ? await chat.scheduleFile(() => uploadFile(id, attachment.file, (done, total) => { scheduleProgress.value = meter(done, total).label }), at, replyTo)
      : await chat.schedule(draft.value, at, replyTo)
    if (!result.ok) {
      scheduleError.value = SCHEDULE_ERRORS[result.code ?? ''] ?? 'Gagal menjadwalkan pesan'
      return
    }
    if (attachment) scheduleAttachment.value = null
    else draft.value = ''
    replyingTo.value = null
    scheduleOpen.value = false
    info.value = 'Pesan dijadwalkan'
  } catch (e) {
    scheduleError.value = e instanceof Error && e.message ? e.message : 'Gagal menjadwalkan pesan'
  } finally {
    scheduleBusy.value = false
    scheduleProgress.value = ''
  }
}

const cancelScheduled = async (scheduleId: string) => {
  if (window.confirm('Batalkan pesan terjadwal ini?')) await chat.cancelScheduled(scheduleId)
}

// jadwal yang baru terkirim lewat server: daftar disegarkan berkala selama halaman terlihat
let scheduledTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  scheduledTimer = setInterval(() => {
    if (snap.value.scheduled.length && document.visibilityState === 'visible') void chat.refreshScheduled()
  }, 30_000)
})
onBeforeUnmount(() => { if (scheduledTimer) clearInterval(scheduledTimer) })

const presenceLine = computed(() => groupPresenceLabel(presenceState.value, memberName))
watch(draft, (text) => { if (text) presence?.notifyTyping() })

const memberName = (userId: string) => {
  const m = members.value.find((x) => x.user_id === userId)
  return m ? m.display_name || `@${m.username}` : 'seorang anggota'
}
const trustKey = (userId: string) => run(async () => {
  await groups.trustMemberKey(userId)
  changedKeys.value = await groups.changedMemberKeys(id)
  return { ok: true }
}, 'Gagal mempercayai kunci', 'Kunci dipercayai')

// ---- file ----
const fileInput = ref<HTMLInputElement | null>(null)
// dokumen butuh koneksi (unggah ke server); teks tetap bisa ditulis dan gagal dengan pesan yang jelas
const online = ref(true)
const syncOnline = () => { online.value = navigator.onLine }
const downloads = ref<Record<string, { progress: string; fraction?: number }>>({})

/** Dokumen dikirim satu per satu: enkripsi + unggah per potongan, lalu pesan berisi kunci file (terenkripsi grup). */
const sendPickedFiles = async (files: File[], label?: string) => {
  if (!group.value || files.length === 0) return
  error.value = ''
  const { allowed, message } = splitByFileLimit(files)
  if (message) window.alert(message)
  const replyTo = replyingTo.value?.id ?? null
  if (allowed.length) replyingTo.value = null
  for (const file of allowed) {
    const meter = createTransferMeter('Mengunggah')
    const sending = chat.sendFile(file.name, (onProgress) => {
      onProgress('Mengenkripsi…')
      return uploadFile(id, file, (done, total) => onProgress(meter(done, total).label))
    }, replyTo, label)
    await scrollToBottom()
    await sending
  }
  await scrollToBottom()
}

const onFilesPicked = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  await sendPickedFiles(files)
}

const download = async (l: GroupLine) => {
  if (!l.file || downloads.value[l.key]?.progress) return
  const meter = createTransferMeter('Mengunduh')
  downloads.value = { ...downloads.value, [l.key]: { progress: 'Mengunduh…' } }
  try {
    await downloadFile(l.file, (done, total) => {
      const { label, fraction } = meter(done, total)
      downloads.value = { ...downloads.value, [l.key]: { progress: label, fraction } }
    })
  } catch {
    error.value = 'Dokumen gagal diunduh'
  }
  downloads.value = { ...downloads.value, [l.key]: { progress: '' } }
}

// teruskan pesan (teks atau file) ke chat/grup lain
const forwardOpen = ref(false)
const forwardPayload = ref<ForwardPayload | null>(null)
const openForward = (l: GroupLine) => {
  const payload: ForwardPayload | null = l.file ? { file: l.file } : l.text ? { text: l.text } : null
  if (!payload) return
  forwardPayload.value = payload
  forwardOpen.value = true
}

const startReply = (l: GroupLine) => {
  replyingTo.value = l
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
}

const confirmRemove = async (l: GroupLine) => {
  if (!window.confirm('Hapus pesan ini?\nBerlaku untuk semua anggota dan tidak bisa dibatalkan.')) return
  if (!(await chat.remove(l.key))) error.value = 'Pesan gagal dihapus'
}

const confirmClearChat = async () => {
  if (window.confirm('Hapus riwayat grup di browser ini?\nPesan di server dan di perangkat lain tidak ikut terhapus.')) await chat.clearLocal()
}

// ---- cari pesan (hanya di perangkat) ----
const searchOpen = ref(false)
const searchQuery = ref('')
const searchBusy = ref(false)
const searchPool = ref<GroupLine[]>([])
const searchInput = ref<HTMLInputElement | null>(null)
const searchHits = computed(() => (searchOpen.value ? searchMessages(searchPool.value, searchQuery.value) : []))

const openSearch = async () => {
  searchOpen.value = true
  await nextTick()
  searchInput.value?.focus()
  searchBusy.value = true
  try {
    searchPool.value = await chat.buildSearchPool()
  } finally {
    searchBusy.value = false
  }
}
const closeSearch = () => {
  searchOpen.value = false
  searchQuery.value = ''
  searchPool.value = []
}
const goToMessage = async (key: string) => {
  closeSearch()
  pinsOpen.value = false
  if (!(await chat.ensureLoaded(key))) return
  await nextTick()
  scroller.value?.querySelector<HTMLElement>(`[data-key="${key}"]`)?.scrollIntoView({ block: 'center' })
  flashKey.value = key
  setTimeout(() => { if (flashKey.value === key) flashKey.value = '' }, 1800)
}

// ---- pengelolaan grup ----
const run = async (action: () => Promise<GroupResult>, fallback: string, done = '') => {
  error.value = ''
  info.value = ''
  busy.value = true
  try {
    const res = await action()
    if (res.ok) {
      info.value = done
      await loadInfo()
    } else {
      error.value = explain(res, fallback)
    }
    return res.ok
  } catch (e) {
    error.value = e instanceof Error ? e.message : fallback
    return false
  } finally {
    busy.value = false
  }
}

const addUser = (user: FoundUser) => run(() => groups.addMember(id, user.id), 'Gagal menambah anggota', 'Anggota ditambahkan')

const makeInvite = async () => {
  const res = await groups.createInvite(id, { expiresInSeconds: 86400, maxUses: 20 })
  if (res.ok && res.invite) inviteLink.value = `${window.location.origin}/grup/gabung#${res.invite.token}`
  else error.value = explain(res, 'Gagal membuat link')
}

const rotate = () => run(() => groups.rotateKey(id), 'Gagal merotasi kunci', 'Kunci grup diganti')
const remove = (m: GroupMember) => run(() => groups.removeMember(id, m.user_id), 'Gagal mengeluarkan anggota', 'Anggota dikeluarkan dan kunci diganti')
const setRole = (m: GroupMember, role: GroupRole) => run(() => groups.setRole(id, m.user_id, role), 'Gagal mengubah peran', 'Peran diubah')
const rename = async () => {
  if (await run(() => groups.rename(id, newName.value), 'Gagal mengganti nama', 'Nama diganti')) newName.value = ''
}
const decide = async (userId: string, approve: boolean) => {
  if (approve) await run(() => groups.addMember(id, userId), 'Gagal menyetujui', 'Anggota disetujui')
  else {
    await groups.rejectJoin(id, userId)
    await loadInfo()
  }
}
const leave = async () => {
  if (await run(() => groups.leave(id), 'Gagal keluar dari grup')) await navigateTo('/chats')
}
const report = async () => {
  if (!reportTarget.value || !reportReason.value) return
  const res = await rpc<{ ok: boolean }>('seru24_report_user', { p_target: reportTarget.value, p_reason: reportReason.value }).catch(() => ({ ok: false }))
  info.value = res.ok ? 'Laporan terkirim' : ''
  error.value = res.ok ? '' : 'Laporan gagal dikirim'
  if (res.ok) {
    reportTarget.value = ''
    reportReason.value = ''
  }
}
</script>

<template>
  <main class="chat">
    <header class="bar row">
      <NuxtLink to="/chats" class="back" aria-label="Kembali">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
      </NuxtLink>
      <Avatar :name="title" :seed="id" :size="40" />
      <div class="who">
        <strong>{{ title }}</strong>
        <p class="muted" :class="{ typing: presenceState.typingIds.length > 0 }">{{ presenceLine || (group ? `${group.member_count} anggota · terenkripsi end-to-end` : 'Memuat…') }}</p>
      </div>
      <button type="button" class="ghost icon" aria-label="Cari pesan" title="Cari pesan" :aria-expanded="searchOpen" @click="searchOpen ? closeSearch() : openSearch()">
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
      </button>
      <button type="button" class="ghost" :aria-expanded="panel" @click="panel = !panel">Info</button>
    </header>

    <section v-if="snap.pins.length" class="panel pinbar" aria-label="Pesan tersemat">
      <button type="button" class="pin-top" :aria-expanded="pinsOpen" @click="pinsOpen = !pinsOpen">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M9 3h6l-1 6 3 3v2h-4v6l-1 1-1-1v-6H7v-2l3-3z" /></svg>
        <span class="pin-text">{{ replySnippet(snap.pins[0]) }}</span>
        <span class="muted pin-count">{{ snap.pins.length }}/{{ MAX_PINS }}</span>
      </button>
      <ul v-if="pinsOpen" class="hits">
        <li v-for="p in snap.pins" :key="p.key" class="pin-item">
          <button type="button" class="hit" @click="goToMessage(p.key)">
            <span class="hit-time">{{ formatTime(p.createdAt) }}</span>
            <span class="hit-text">{{ replySnippet(p) }}</span>
          </button>
          <button type="button" class="ghost icon" aria-label="Lepas pin" title="Lepas pin" @click="chat.togglePin(p.key)">&times;</button>
        </li>
      </ul>
    </section>

    <section v-if="searchOpen" class="panel search" role="search">
      <div class="row">
        <input ref="searchInput" v-model="searchQuery" type="search" placeholder="Cari di grup ini" autocomplete="off" aria-label="Cari pesan" @keydown.esc="closeSearch">
        <button type="button" class="ghost" @click="closeSearch">Tutup</button>
      </div>
      <p class="muted">Pencarian hanya di perangkat ini; tidak memakai server.</p>
      <p v-if="searchBusy" class="muted">Menyiapkan pesan…</p>
      <p v-else-if="searchQuery.trim() && searchHits.length === 0" class="muted">Tidak ada pesan yang cocok.</p>
      <ul v-if="searchHits.length" class="hits">
        <li v-for="hit in searchHits" :key="hit.key">
          <button type="button" class="hit" @click="goToMessage(hit.key)">
            <span class="hit-time">{{ formatTime(hit.createdAt) }}</span>
            <span class="hit-text">{{ hit.before }}<mark>{{ hit.match }}</mark>{{ hit.after }}</span>
          </button>
        </li>
      </ul>
    </section>

    <section v-if="panel && group" class="panel stack">
      <p v-if="group.rotation_needed && isAdmin" class="warn">
        Ada anggota yang keluar. Ganti kunci grup agar ia tidak bisa membaca pesan baru.
      </p>
      <h2>{{ group.member_count }} anggota</h2>
      <ul class="members">
        <li v-for="m in members" :key="m.user_id" class="member">
          <div class="row">
            <span class="grow">{{ m.display_name || `@${m.username}` }} <span class="muted">@{{ m.username }} · {{ m.role }}</span></span>
            <button
              v-if="m.user_id !== account.me?.id"
              type="button"
              class="icon-report"
              :class="{ on: reportTarget === m.user_id }"
              :disabled="busy"
              :aria-label="`Laporkan ${m.display_name || m.username}`"
              title="Laporkan"
              @click="reportTarget = reportTarget === m.user_id ? '' : m.user_id"
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></svg>
            </button>
          </div>
          <div v-if="m.user_id !== account.me?.id && m.role !== 'owner' && (isOwner || isAdmin)" class="row wrap">
            <button v-if="isOwner" type="button" :disabled="busy" @click="setRole(m, m.role === 'admin' ? 'member' : 'admin')">
              {{ m.role === 'admin' ? 'Cabut admin' : 'Jadikan admin' }}
            </button>
            <button v-if="isOwner" type="button" :disabled="busy" @click="setRole(m, 'owner')">Pindah pemilik</button>
            <button v-if="isAdmin && (isOwner || m.role === 'member')" type="button" class="danger" :disabled="busy" @click="remove(m)">Keluarkan</button>
          </div>
          <div v-if="reportTarget === m.user_id" class="row wrap">
            <select v-model="reportReason" aria-label="Alasan laporan">
              <option value="">Laporkan karena…</option>
              <option v-for="r in REPORT_REASONS" :key="r.value" :value="r.value">{{ r.label }}</option>
            </select>
            <button type="button" :disabled="!reportReason" @click="report">Kirim laporan</button>
          </div>
        </li>
      </ul>

      <template v-if="isAdmin">
        <UserSuggest
          input-id="add-member-input"
          placeholder="Tambah anggota: ketik username atau nama"
          action-label="Tambah"
          :exclude="members.map((m) => m.user_id)"
          :busy="busy"
          @pick="addUser"
        />
        <form class="row" @submit.prevent="rename">
          <label for="rename-input" class="sr-only">Nama baru</label>
          <input id="rename-input" v-model="newName" placeholder="Ganti nama grup" maxlength="100" autocomplete="off">
          <button type="submit" :disabled="busy || !newName.trim()">Ganti</button>
        </form>
        <div class="row wrap">
          <button type="button" :disabled="busy" @click="makeInvite">Buat link undangan</button>
          <button type="button" :disabled="busy" @click="rotate">Ganti kunci grup</button>
        </div>
        <input v-if="inviteLink" :value="inviteLink" readonly aria-label="Link undangan" @focus="($event.target as HTMLInputElement).select()">
        <template v-if="requests.length">
          <h2>Permintaan bergabung</h2>
          <ul class="members">
            <li v-for="r in requests" :key="r.user_id" class="row wrap">
              <span class="grow">{{ r.display_name || `@${r.username}` }} <span class="muted">@{{ r.username }}</span></span>
              <button type="button" class="primary" :disabled="busy" @click="decide(r.user_id, true)">Setujui</button>
              <button type="button" :disabled="busy" @click="decide(r.user_id, false)">Tolak</button>
            </li>
          </ul>
        </template>
      </template>
      <div class="row wrap">
        <button type="button" class="danger" @click="confirmClearChat">Hapus riwayat grup di browser ini</button>
        <button type="button" class="danger" :disabled="busy" @click="leave">Keluar dari grup</button>
      </div>
    </section>

    <div v-if="changedKeys.length" class="panel warn" role="alert">
      <div v-for="uid in changedKeys" :key="uid" class="row wrap">
        <span class="grow">Kunci keamanan {{ memberName(uid) }} berubah. Pastikan lewat jalur lain sebelum mempercayainya.</span>
        <button type="button" :disabled="busy" @click="trustKey(uid)">Percayai</button>
      </div>
    </div>
    <div ref="scroller" class="messages" @scroll.passive="onMessagesScroll">
      <p v-if="snap.loadingOlder" class="older muted">Memuat pesan lama…</p>
      <button v-else-if="snap.hasOlder" type="button" class="older" @click="loadOlder">Muat pesan lama</button>
      <template v-for="(l, i) in lines" :key="l.key">
        <div v-if="dayLabelAt(i)" class="day"><span>{{ dayLabelAt(i) }}</span></div>
        <div class="bubble" :data-key="l.key" :class="{ mine: l.mine, revised: l.revised, failed: l.failed, tight: isTight(i), flash: flashKey === l.key }">
          <div v-if="showSender(i) || (l.id && !l.pending && !l.deleted)" class="head row">
            <span class="sender grow">{{ showSender(i) ? l.sender : '' }}</span>
            <div class="actions row">
              <button
                v-if="l.id && !l.pending && !l.deleted"
                type="button"
                class="icon-pin"
                :class="{ on: snap.pinKeys.includes(l.key) }"
                :aria-pressed="snap.pinKeys.includes(l.key)"
                :disabled="!snap.pinKeys.includes(l.key) && snap.pinFull"
                :aria-label="snap.pinKeys.includes(l.key) ? 'Lepas pin' : 'Sematkan pesan'"
                :title="snap.pinKeys.includes(l.key) ? 'Lepas pin' : snap.pinFull ? `Maksimal ${MAX_PINS} pin, lepas satu dulu` : 'Sematkan'"
                @click="chat.togglePin(l.key)"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M9 3h6l-1 6 3 3v2h-4v6l-1 1-1-1v-6H7v-2l3-3z" /></svg>
              </button>
              <button v-if="l.id && !l.pending && !l.deleted" type="button" class="icon-reply" aria-label="Balas pesan" title="Balas" @click="startReply(l)">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 8L5 13l5 5" /><path d="M5 13h9a5 5 0 0 1 5 5" /></svg>
              </button>
              <button v-if="l.id && !l.pending && !l.deleted && (l.file || l.text)" type="button" class="icon-fwd" aria-label="Teruskan pesan" title="Teruskan" @click="openForward(l)">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 8l5 5-5 5" /><path d="M19 13h-9a5 5 0 0 0-5 5" /></svg>
              </button>
              <button v-if="l.mine && l.id && !l.deleted" type="button" class="icon-del" aria-label="Hapus pesan" title="Hapus pesan" @click="confirmRemove(l)">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>
              </button>
            </div>
          </div>
          <div v-if="l.replyTo && !l.deleted" class="quote">
            <strong v-if="chat.quote(l).who">{{ chat.quote(l).who }}</strong>
            <span>{{ chat.quote(l).snippet }}</span>
          </div>
          <p v-if="l.deleted" class="muted"><em>Pesan dihapus</em></p>
          <VoiceBubble
            v-else-if="l.file && isVoiceFile(l.file)"
            :playing="voicePlayer.stateOf(l.key).state === 'playing'"
            :progress="voicePlayer.progress(l.key, l.file)"
            :label="voicePlayer.label(l.key, l.file)"
            :disabled="l.pending"
            @toggle="voicePlayer.toggle(l.key, l.file)"
          />
          <template v-else-if="l.file && isPreviewableImage(l.file)">
            <ImagePreview :file="l.file" />
            <FileCard
              :file="l.file"
              :progress="l.progress || downloads[l.key]?.progress"
              :fraction="downloads[l.key]?.fraction"
              :pending="l.pending"
              @download="download(l)"
            />
          </template>
          <FileCard
            v-else-if="l.file"
            :file="l.file"
            :progress="l.progress || downloads[l.key]?.progress"
            :fraction="downloads[l.key]?.fraction"
            :pending="l.pending"
            @download="download(l)"
          />
          <p v-else-if="l.text === null" class="muted"><em>Pesan tidak dapat dibuka</em></p>
          <p v-else class="text">{{ l.text }}</p>
          <div class="foot row">
            <span class="muted">{{ status(l).text }}</span>
            <span v-if="status(l).ticks" class="ticks" :class="{ read: status(l).read }" :aria-label="status(l).read ? 'Dibaca semua' : 'Terkirim'">{{ status(l).ticks }}</span>
          </div>
        </div>
      </template>
      <p v-if="snap.ready && !lines.length" class="muted empty">Belum ada pesan.</p>
    </div>

    <p v-if="info" class="muted" role="status">{{ info }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-if="replyingTo" class="replying row">
      <div class="quote grow">
        <strong>Membalas {{ replyingTo.mine ? 'diri sendiri' : replyingTo.sender }}</strong>
        <span>{{ replySnippet(replyingTo) }}</span>
      </div>
      <button type="button" class="icon-del" aria-label="Batal membalas" title="Batal" @click="replyingTo = null">&times;</button>
    </div>
    <ul v-if="snap.scheduled.length" class="scheduled" aria-label="Pesan terjadwal">
      <li v-for="item in snap.scheduled" :key="item.row.id" :class="{ failed: item.row.status === 'failed' }">
        <span class="when">{{ item.row.status === 'failed' ? 'Gagal' : formatScheduleTime(item.row.send_at, new Date()) }}</span>
        <span class="what">{{ item.row.status === 'failed' ? scheduledFailureText(item.row) : (item.text ?? 'Pesan terjadwal') }}</span>
        <button type="button" class="icon-del" :aria-label="item.row.status === 'failed' ? 'Hapus dari daftar' : 'Batalkan pesan terjadwal'" title="Batalkan" @click="cancelScheduled(item.row.id)">&times;</button>
      </li>
    </ul>
    <div v-if="recorder.recording.value" class="composer row recording" role="group" aria-label="Merekam pesan suara">
      <button type="button" class="attach" aria-label="Batalkan rekaman" title="Batalkan" @click="recorder.cancel">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>
      </button>
      <span class="rec-dot" aria-hidden="true" />
      <span class="rec-time" aria-live="off">{{ formatClockSeconds(recorder.seconds.value) }}</span>
      <span class="rec-hint muted">Merekam…</span>
      <button type="button" class="attach" aria-label="Jadwalkan pesan suara" title="Jadwalkan" :disabled="!online" @click="scheduleRecording">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      </button>
      <button type="button" class="primary send" aria-label="Kirim pesan suara" @click="recorder.finish">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14" /><path d="M13 6l6 6-6 6" /></svg>
      </button>
    </div>
    <form v-else class="composer row" @submit.prevent="send">
      <label for="group-file-input" class="sr-only">Lampirkan file</label>
      <input id="group-file-input" ref="fileInput" type="file" multiple hidden @change="onFilesPicked">
      <input ref="scheduleFileInput" type="file" hidden aria-hidden="true" tabindex="-1" @change="onScheduleFilePicked">
      <button type="button" class="attach" aria-label="Kirim dokumen" :title="online ? 'Kirim dokumen (maks 50 MB per file)' : 'Butuh koneksi untuk mengirim dokumen'" :disabled="!online" @click="fileInput?.click()">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" /></svg>
      </button>
      <label for="group-message-draft" class="sr-only">Tulis pesan</label>
      <textarea
        id="group-message-draft"
        v-model="draft"
        rows="1"
        :maxlength="MAX_TEXT_LENGTH"
        placeholder="Tulis pesan"
        @keydown.enter.exact.prevent="send"
        @keydown.alt.enter.prevent="openSchedule()"
      />
      <button
        v-if="draft.trim()"
        type="button"
        class="attach"
        aria-label="Jadwalkan pesan"
        title="Jadwalkan pesan (Alt+Enter)"
        :disabled="scheduleBusy"
        @click="openSchedule()"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      </button>
      <button
        v-else
        type="button"
        class="attach"
        aria-label="Jadwalkan dokumen"
        title="Jadwalkan dokumen"
        :disabled="scheduleBusy || !online"
        @click="scheduleFileInput?.click()"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      </button>
      <button
        v-if="!draft.trim() && canRecord"
        type="button"
        class="primary send"
        aria-label="Rekam pesan suara"
        title="Rekam pesan suara"
        @click="recorder.start"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>
      </button>
      <button v-else class="primary send" type="submit" aria-label="Kirim pesan" :disabled="!draft.trim()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14" /><path d="M13 6l6 6-6 6" /></svg>
      </button>
    </form>
    <ScheduleDialog
      :open="scheduleOpen"
      :busy="scheduleBusy"
      :error="scheduleError"
      :subject="scheduleAttachment?.label"
      :progress="scheduleProgress"
      @close="closeSchedule"
      @pick="confirmSchedule"
      @invalid="(message) => { scheduleError = message }"
    />
    <ForwardDialog :open="forwardOpen" :payload="forwardPayload" @close="forwardOpen = false" />
    <DropOverlay v-if="dragging" :target="title" />
  </main>
</template>

<style scoped>
.chat { max-width: 760px; margin: 0 auto; height: 100dvh; display: flex; flex-direction: column; padding: 10px 14px; gap: 8px; }
.bar { gap: 10px; }
.back { color: inherit; display: grid; place-items: center; }
.who { flex: 1; min-width: 0; display: grid; }
.who strong, .who p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 0; }
.grow { flex: 1; min-width: 0; }
.wrap { flex-wrap: wrap; }
.panel { display: grid; gap: 8px; padding: 10px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; }
.stack { max-height: 45vh; overflow-y: auto; }
.panel h2 { margin: 2px 0 0; font-size: 15px; }
.panel .row input { flex: 1; }
.warn { margin: 0; color: var(--danger); font-size: 14px; }
.danger { color: var(--danger); }
.members { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; }
.member { display: grid; gap: 6px; }
.typing { color: var(--accent); font-style: italic; }
.scheduled { list-style: none; margin: 0; padding: 6px 14px; display: grid; gap: 4px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); font-size: 13px; }
.scheduled li { display: flex; align-items: center; gap: 8px; min-width: 0; }
.scheduled .when { flex: none; color: var(--accent); font-weight: 600; }
.scheduled .what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
.scheduled .failed .when { color: var(--danger, #dc2626); }
.recording { align-items: center; gap: 10px; }
.rec-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--danger); animation: rec-pulse 1.2s ease-in-out infinite; }
.rec-time { font-variant-numeric: tabular-nums; font-weight: 600; }
.rec-hint { flex: 1; }
@keyframes rec-pulse { 50% { opacity: 0.35; } }
.attach { display: grid; place-items: center; flex: none; width: 40px; min-height: 40px; height: 40px; padding: 0; border-radius: 50%; border-color: transparent; background: transparent; color: var(--muted); }
.attach:hover:not(:disabled) { background: color-mix(in srgb, var(--text) 8%, transparent); color: var(--text); }
.icon-report { background: none; border: 0; padding: 2px; color: var(--muted); cursor: pointer; line-height: 0; }
.icon-report.on { color: var(--accent); }
.pin-top { display: flex; align-items: center; gap: 8px; width: 100%; background: none; border: 0; padding: 0; color: inherit; text-align: left; }
.pin-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hits { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; max-height: 38vh; overflow-y: auto; }
.pin-item { display: flex; align-items: center; gap: 6px; }
.hit { flex: 1; display: grid; gap: 2px; text-align: left; background: none; border: 0; padding: 6px 4px; color: inherit; }
.hit-time { font-size: 11px; color: var(--muted); }
.hit-text { overflow-wrap: anywhere; }
.messages { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding: 4px 2px; }
.older { align-self: center; font-size: 13px; }
.day { align-self: center; margin: 8px 0 2px; font-size: 12px; color: var(--muted); }
.bubble { display: grid; gap: 3px; max-width: 82%; align-self: flex-start; padding: 8px 12px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); }
.bubble.mine { align-self: flex-end; background: color-mix(in srgb, var(--accent) 14%, var(--surface)); }
.bubble.revised { border-style: dashed; }
.bubble.failed { border-color: var(--danger); }
.bubble.tight { margin-top: -3px; }
.bubble.flash { outline: 2px solid var(--accent); }
.sender { font-size: 12px; font-weight: 600; color: var(--accent); }
.head { align-items: center; gap: 8px; min-height: 18px; }
.actions { gap: 4px; flex: none; }
.quote { display: grid; gap: 1px; padding: 4px 8px; border-left: 3px solid var(--accent); border-radius: 4px; background: color-mix(in srgb, var(--accent) 8%, transparent); font-size: 13px; }
.text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.foot { justify-content: flex-end; gap: 6px; font-size: 11px; }
.ticks { color: var(--muted); }
.ticks.read { color: var(--accent); }
.icon-pin, .icon-reply, .icon-del, .icon-fwd { background: none; border: 0; padding: 2px; color: var(--muted); cursor: pointer; line-height: 0; }
.icon-pin.on { color: var(--accent); }
.empty { text-align: center; padding: 24px 0; }
.replying { padding: 6px 10px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
.composer { gap: 8px; align-items: flex-end; }
.composer textarea { flex: 1; resize: none; max-height: 140px; }
</style>
