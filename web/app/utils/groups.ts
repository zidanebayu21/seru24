import { createGroups } from '#shared/group-core'

export type { GroupMember, GroupMessage, GroupResult, GroupRole, GroupSummary, InviteTicket } from '#shared/group-core'

// Logika grup chat bersama web dan mobile ada di shared/group-core.ts; group key juga disimpan terenkripsi di IndexedDB
// perangkat ini (utils/chatStorage.ts) supaya pesan yang sudah dimuat terbaca lagi tanpa jaringan.
export const groups = createGroups({
  rpc,
  getKeyring: () => getKeyring(),
  getMe: () => account.me,
  keyCache: {
    get: (conversationId, keyEpoch) => loadLocalGroupKey(account.me?.id ?? '', conversationId, keyEpoch),
    set: (conversationId, keyEpoch, key) => saveLocalGroupKey(account.me?.id ?? '', conversationId, keyEpoch, key),
  },
})
