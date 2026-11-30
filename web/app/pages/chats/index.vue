<script setup lang="ts">
const conversations = ref<Conversation[]>([])
const error = ref('')
const busy = ref(false)
const hasMore = ref(false)
const loadingMore = ref(false)

const saveCache = async (myId: string | undefined, fresh: Conversation[]) => {
  if (!myId) return
  const cached = hasMore.value ? await loadLocalConversations(myId).catch(() => []) : []
  saveLocalConversations(myId, cacheableConversations(fresh, cached, hasMore.value)).catch(() => undefined)
}

const load = async () => {
  const myId = account.me?.id
  if (myId && conversations.value.length === 0) {
    const cached = await loadLocalConversations(myId).catch(() => [])
    if (cached.length > 0) conversations.value = cached
  }
  try {
    // muat ulang sebanyak yang sudah tampil (minimal satu halaman) agar daftar tidak menciut saat ada pesan baru
    const limit = Math.max(CONVERSATION_PAGE_SIZE, conversations.value.length)
    const fresh = await listConversations({ limit })
    conversations.value = fresh
    hasMore.value = fresh.length >= limit
    await saveCache(myId, fresh)
  } catch {
    if (conversations.value.length === 0) error.value = 'Gagal memuat percakapan'
  }
}

const loadMore = async () => {
  if (loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  try {
    const page = await listConversations({ limit: CONVERSATION_PAGE_SIZE, offset: conversations.value.length })
    conversations.value = appendConversations(conversations.value, page)
    hasMore.value = page.length >= CONVERSATION_PAGE_SIZE
    await saveCache(account.me?.id, conversations.value)
  } catch {
    error.value = 'Gagal memuat percakapan berikutnya'
  } finally {
    loadingMore.value = false
  }
}

interface GroupListItem {
  group: GroupSummary
  name: string
  preview: string
}
const groupItems = ref<GroupListItem[]>([])
const NAME_UNAVAILABLE = 'Grup (kunci tidak tersedia)'

/**
 * Daftar grup dari penyimpanan perangkat tampil dulu (seketika dan tetap ada saat offline); jaringan menyusul.
 * Nama dan pratinjau hanya diambil ulang bila berubah (nama terenkripsi atau waktu pesan terakhir), bukan tiap muat.
 */
const loadGroups = async () => {
  const myId = account.me?.id
  if (myId && groupItems.value.length === 0) {
    const cached = await loadLocalGroupList<GroupListItem>(myId).catch(() => [])
    if (cached.length > 0) groupItems.value = cached
  }
  try {
    const rows = await groups.listGroups()
    const known = new Map(groupItems.value.map((item) => [item.group.id, item]))
    const items = await Promise.all(
      rows.map(async (group): Promise<GroupListItem> => {
        const old = known.get(group.id)
        const sameName = old && old.name !== NAME_UNAVAILABLE && old.group.name_ciphertext === group.name_ciphertext
        const samePreview = old && old.group.last_message_at === group.last_message_at
        return {
          group,
          name: sameName ? old.name : ((await groups.groupName(group)) ?? NAME_UNAVAILABLE),
          preview: samePreview ? old.preview : await groups.lastPreview(group),
        }
      }),
    )
    groupItems.value = items
    if (myId) saveLocalGroupList(myId, items).catch(() => undefined)
  } catch {
    // grup bersifat tambahan: daftar chat 1-ke-1 tetap tampil bila grup gagal dimuat (atau offline: dari penyimpanan perangkat)
  }
}

const reloadAll = () => Promise.all([load(), loadGroups()])

let reloadTimer: ReturnType<typeof setTimeout> | undefined
const stopInbox = onInbox((event) => {
  if (event !== 'message_new' && event !== 'group_update') return
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(reloadAll, 300)
})
// tab terlihat lagi / koneksi kembali: siaran realtime yang terlewat (jumlah belum dibaca, urutan) disusul
const reloadOnReturn = () => {
  if (document.visibilityState === 'visible') void load()
}
onMounted(() => {
  document.addEventListener('visibilitychange', reloadOnReturn)
  window.addEventListener('online', reloadOnReturn)
})
onBeforeUnmount(() => {
  stopInbox()
  clearTimeout(reloadTimer)
  document.removeEventListener('visibilitychange', reloadOnReturn)
  window.removeEventListener('online', reloadOnReturn)
})

const startChat = async (user: FoundUser) => {
  busy.value = true
  try {
    const result = await rpc<{ ok: boolean; conversation_id?: string }>('seru24_start_direct_chat', { p_target: user.id })
    if (result.ok && result.conversation_id) {
      await navigateTo(`/chats/${result.conversation_id}`)
    } else {
      error.value = 'Tidak dapat memulai percakapan dengan pengguna ini'
    }
  } catch {
    error.value = 'Tidak dapat memulai percakapan'
  } finally {
    busy.value = false
  }
}

onMounted(reloadAll)
</script>

<template>
  <main class="page">
    <header class="top row">
      <h1 class="title">Chat</h1>
      <NuxtLink to="/grup/baru" class="new-group">Grup baru</NuxtLink>
      <AccountMenu />
    </header>

    <UserSuggest input-id="search-username-input" placeholder="Cari username atau nama" action-label="Chat" :busy="busy" @pick="startChat" />
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <ul v-if="groupItems.length" class="list">
      <li v-for="item in groupItems" :key="item.group.id">
        <NuxtLink :to="`/grup/${item.group.id}`" class="item">
          <Avatar :name="item.name" :seed="item.group.id" :size="46" />
          <div class="who">
            <div class="line">
              <strong>{{ item.name }}</strong>
              <span class="time" :class="{ fresh: item.group.unread > 0 }">{{ formatTime(item.group.last_message_at) }}</span>
            </div>
            <div class="line">
              <p class="sub">{{ item.preview || `Grup · ${item.group.member_count} anggota` }}</p>
              <span v-if="item.group.unread > 0" class="badge">{{ item.group.unread }}</span>
            </div>
          </div>
        </NuxtLink>
      </li>
    </ul>

    <ul v-if="conversations.length" class="list">
      <li v-for="c in conversations" :key="c.id">
        <NuxtLink :to="`/chats/${c.id}`" class="item">
          <Avatar :name="peerLabel(c)" :seed="c.peer_username" :size="46" />
          <div class="who">
            <div class="line">
              <strong>{{ peerLabel(c) }}</strong>
              <span class="time" :class="{ fresh: c.unread > 0 }">{{ formatTime(c.last_message_at) }}</span>
            </div>
            <div class="line">
              <p class="sub">
                <template v-if="isIncomingRequest(c)">Permintaan chat baru</template>
                <template v-else-if="c.status === 'pending'">Menunggu diterima</template>
                <template v-else>@{{ c.peer_username }}</template>
              </p>
              <span v-if="c.unread > 0" class="badge">{{ c.unread }}</span>
            </div>
          </div>
        </NuxtLink>
      </li>
    </ul>
    <button v-if="hasMore" class="more" type="button" :disabled="loadingMore" @click="loadMore">
      {{ loadingMore ? 'Memuat…' : 'Muat lebih banyak' }}
    </button>
    <p v-if="!conversations.length && !groupItems.length" class="muted empty">Belum ada percakapan. Cari teman dengan username-nya.</p>
  </main>
</template>

<style scoped>
.page { max-width: 640px; margin: 0 auto; padding: 20px 16px 32px; display: grid; gap: 14px; }
.top { justify-content: space-between; }
.title { margin: 0; font-size: 28px; line-height: 1.1; letter-spacing: -.03em; flex: 1; }
.new-group { font-size: 14px; font-weight: 600; color: var(--accent); text-decoration: none; }
.more { justify-self: center; }
.list {
  margin: 0;
  padding: 0;
  list-style: none;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 16px;
}
.list li + li { border-top: 1px solid var(--border); }
.item {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 12px 14px;
  color: inherit;
  text-decoration: none;
  transition: background-color .12s;
}
.item:hover { background: color-mix(in srgb, var(--accent) 7%, var(--surface)); }
.item:focus-visible { outline-offset: -2px; }
.who { flex: 1; min-width: 0; display: grid; gap: 2px; }
.line { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }
.line strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.sub { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 13.5px; }
.time { flex: none; color: var(--muted); font-size: 12px; }
.time.fresh { color: var(--accent); font-weight: 600; }
.empty { text-align: center; padding: 40px 0; }
</style>
