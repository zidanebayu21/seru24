<script setup lang="ts">
// Chat grup E2EE. Group key dibuka di perangkat ini (shared/group-core.ts) dan selalu dicek dengan key_check.
const route = useRoute()
const id = String(route.params.id)

interface Line { id: string; seq: number; mine: boolean; sender: string; text: string; time: string }

const group = ref<GroupSummary | null>(null)
const title = ref('Grup')
const members = ref<GroupMember[]>([])
const lines = ref<Line[]>([])
const draft = ref('')
const error = ref('')
const info = ref('')
const busy = ref(false)
const panel = ref(false)
const newName = ref('')
const addQuery = ref('')
const inviteLink = ref('')
const requests = ref<Array<{ user_id: string; username: string; display_name: string }>>([])

const isAdmin = computed(() => group.value?.role === 'owner' || group.value?.role === 'admin')
const isOwner = computed(() => group.value?.role === 'owner')
const label = (userId: string | null) => {
  const m = members.value.find((x) => x.user_id === userId)
  return m ? m.display_name || `@${m.username}` : 'Mantan anggota'
}

const GROUP_ERRORS: Record<string, string> = {
  forbidden: 'Anda tidak punya izin untuk aksi ini',
  not_member: 'Anda bukan anggota grup ini',
  epoch_conflict: 'Kunci grup baru saja berubah, coba lagi',
  stale_epoch: 'Kunci grup baru saja berubah, coba lagi',
  stale_key: 'Kunci salah satu anggota berubah, coba lagi',
  unavailable: 'Pengguna tidak bisa ditambahkan (diblokir atau tidak aktif)',
  already_member: 'Pengguna sudah menjadi anggota',
  group_full: 'Grup sudah penuh',
  owner_must_transfer: 'Pindahkan kepemilikan ke anggota lain sebelum keluar',
  member_mismatch: 'Daftar anggota berubah, coba lagi',
  rate_limited: 'Terlalu sering, coba lagi nanti',
}
const explain = (res: GroupResult, fallback: string) => GROUP_ERRORS[res.code ?? ''] ?? fallback

const toLine = async (m: GroupMessage): Promise<Line | null> => {
  const text = await groups.decryptText(m)
  if (text === null) return null
  const me = account.me?.id
  return { id: m.id, seq: m.seq, mine: m.sender_id === me, sender: label(m.sender_id), text, time: formatTime(m.offline_sent_at ?? m.created_at) }
}

const loadInfo = async () => {
  group.value = await groups.getGroup(id)
  title.value = (await groups.groupName(group.value)) ?? 'Grup (kunci tidak tersedia)'
  members.value = await groups.getMembers(id)
  requests.value = isAdmin.value ? await groups.listJoinRequests(id) : []
}

const loadMessages = async (afterSeq?: number) => {
  const rows = await groups.fetchMessages(id, { afterSeq, limit: 50 })
  const ordered = afterSeq === undefined ? [...rows].reverse() : rows
  const fresh = (await Promise.all(ordered.map(toLine))).filter((l): l is Line => l !== null)
  lines.value = afterSeq === undefined ? fresh : [...lines.value, ...fresh.filter((l) => !lines.value.some((x) => x.id === l.id))]
  const last = rows.reduce((max, r) => Math.max(max, r.seq), 0)
  if (last > 0) void rpc('seru24_mark_read', { p_conversation_id: id, p_seq: last }).catch(() => undefined)
}

const load = async () => {
  try {
    await loadInfo()
    await loadMessages()
  } catch {
    error.value = 'Gagal memuat grup'
  }
}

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

const send = async () => {
  const text = draft.value.trim()
  if (!text || !group.value) return
  error.value = ''
  busy.value = true
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const params = await groups.encryptText(id, group.value.key_epoch, text)
      const res = await rpc<GroupResult>('seru24_send_group_message', params)
      if (res.ok) {
        draft.value = ''
        await loadMessages(lines.value.at(-1)?.seq ?? 0)
        return
      }
      if (res.code !== 'stale_epoch') {
        error.value = explain(res, 'Pesan gagal terkirim')
        return
      }
      await loadInfo() // epoch berubah saat mengetik: ambil epoch terbaru lalu coba sekali lagi
    }
    error.value = explain({ ok: false, code: 'stale_epoch' }, 'Pesan gagal terkirim')
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Pesan gagal terkirim'
  } finally {
    busy.value = false
  }
}

const addByUsername = async () => {
  const username = addQuery.value.trim().toLowerCase().replace(/^@/, '')
  if (!username) return
  const [user] = await rpc<FoundUser[]>('seru24_search_user', { p_username: username }).catch(() => [])
  if (!user) {
    error.value = 'Pengguna tidak ditemukan'
    return
  }
  if (await run(() => groups.addMember(id, user.id), 'Gagal menambah anggota', 'Anggota ditambahkan')) addQuery.value = ''
}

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

const stop = onInbox((event, payload) => {
  if (payload.conversation_id !== id) return
  if (event === 'group_update') void loadInfo().then(() => loadMessages(lines.value.at(-1)?.seq ?? 0)).catch(() => undefined)
  else if (event === 'message_new') void loadMessages(lines.value.at(-1)?.seq ?? 0).catch(() => undefined)
})
onBeforeUnmount(stop)
onMounted(load)
</script>

<template>
  <main class="page">
    <header class="top row">
      <NuxtLink to="/chats" class="back" aria-label="Kembali">←</NuxtLink>
      <h1 class="title grow">{{ title }}</h1>
      <button type="button" @click="panel = !panel">{{ panel ? 'Tutup' : 'Info' }}</button>
    </header>

    <section v-if="panel && group" class="panel">
      <p v-if="group.rotation_needed && isAdmin" class="warn">
        Ada anggota yang keluar. Ganti kunci grup agar ia tidak bisa membaca pesan baru.
      </p>
      <h2>{{ group.member_count }} anggota</h2>
      <ul class="members">
        <li v-for="m in members" :key="m.user_id" class="row">
          <span class="grow">{{ m.display_name || `@${m.username}` }} <span class="muted">@{{ m.username }} · {{ m.role }}</span></span>
          <template v-if="m.user_id !== account.me?.id && m.role !== 'owner'">
            <button v-if="isOwner" type="button" :disabled="busy" @click="setRole(m, m.role === 'admin' ? 'member' : 'admin')">
              {{ m.role === 'admin' ? 'Cabut admin' : 'Jadikan admin' }}
            </button>
            <button v-if="isOwner" type="button" :disabled="busy" @click="setRole(m, 'owner')">Pindah pemilik</button>
            <button v-if="isAdmin && (isOwner || m.role === 'member')" type="button" :disabled="busy" @click="remove(m)">Keluarkan</button>
          </template>
        </li>
      </ul>

      <template v-if="isAdmin">
        <form class="row" @submit.prevent="addByUsername">
          <label for="add-member-input" class="sr-only">Tambah anggota</label>
          <input id="add-member-input" v-model="addQuery" placeholder="Tambah lewat username" maxlength="31" autocomplete="off">
          <button type="submit" :disabled="busy">Tambah</button>
        </form>
        <form class="row" @submit.prevent="rename">
          <label for="rename-input" class="sr-only">Nama baru</label>
          <input id="rename-input" v-model="newName" placeholder="Ganti nama grup" maxlength="100" autocomplete="off">
          <button type="submit" :disabled="busy || !newName.trim()">Ganti</button>
        </form>
        <div class="row">
          <button type="button" :disabled="busy" @click="makeInvite">Buat link undangan</button>
          <button type="button" :disabled="busy" @click="rotate">Ganti kunci grup</button>
        </div>
        <input v-if="inviteLink" :value="inviteLink" readonly aria-label="Link undangan" @focus="($event.target as HTMLInputElement).select()">
        <template v-if="requests.length">
          <h2>Permintaan bergabung</h2>
          <ul class="members">
            <li v-for="r in requests" :key="r.user_id" class="row">
              <span class="grow">{{ r.display_name || `@${r.username}` }} <span class="muted">@{{ r.username }}</span></span>
              <button type="button" class="primary" :disabled="busy" @click="decide(r.user_id, true)">Setujui</button>
              <button type="button" :disabled="busy" @click="decide(r.user_id, false)">Tolak</button>
            </li>
          </ul>
        </template>
      </template>
      <button type="button" class="danger" :disabled="busy" @click="leave">Keluar dari grup</button>
    </section>

    <ul class="msgs" aria-live="polite">
      <li v-for="l in lines" :key="l.id" :class="['bubble', { mine: l.mine }]">
        <span v-if="!l.mine" class="who">{{ l.sender }}</span>
        <span class="text">{{ l.text }}</span>
        <span class="time">{{ l.time }}</span>
      </li>
    </ul>
    <p v-if="!lines.length" class="muted empty">Belum ada pesan.</p>

    <p v-if="info" class="muted" role="status">{{ info }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <form class="row composer" @submit.prevent="send">
      <label for="group-message-input" class="sr-only">Pesan</label>
      <input id="group-message-input" v-model="draft" placeholder="Tulis pesan" maxlength="4000" autocomplete="off">
      <button class="primary" type="submit" :disabled="busy || !draft.trim()">Kirim</button>
    </form>
  </main>
</template>

<style scoped>
.page { max-width: 640px; margin: 0 auto; padding: 16px; display: grid; gap: 12px; }
.title { margin: 0; font-size: 20px; letter-spacing: -.02em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.back { font-size: 22px; text-decoration: none; color: inherit; }
.grow { flex: 1; min-width: 0; }
.row input { flex: 1; }
.panel { display: grid; gap: 10px; padding: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; }
.panel h2 { margin: 4px 0 0; font-size: 15px; }
.warn { margin: 0; color: var(--danger); font-size: 14px; }
.members { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.members li { flex-wrap: wrap; }
.danger { color: var(--danger); }
.msgs { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.bubble { display: grid; gap: 2px; max-width: 80%; padding: 8px 12px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); justify-self: start; }
.bubble.mine { justify-self: end; background: color-mix(in srgb, var(--accent) 14%, var(--surface)); }
.who { font-size: 12px; font-weight: 600; color: var(--accent); }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.time { font-size: 11px; color: var(--muted); justify-self: end; }
.empty { text-align: center; padding: 24px 0; }
.composer { position: sticky; bottom: 0; padding: 8px 0; background: var(--bg, transparent); }
</style>
