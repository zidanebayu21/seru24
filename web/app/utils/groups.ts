import { createGroups } from '#shared/group-core'

export type { GroupMember, GroupMessage, GroupResult, GroupRole, GroupSummary, InviteTicket } from '#shared/group-core'

// Logika grup chat bersama web dan mobile ada di shared/group-core.ts; group key hanya di memori halaman.
export const groups = createGroups({
  rpc,
  getKeyring: () => getKeyring(),
  getMe: () => account.me,
})
