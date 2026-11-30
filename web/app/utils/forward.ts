import { createForwarder, destinationsFrom, type Destination } from '#shared/forward-core'

// Teruskan pesan: pengirim ke tujuan mana pun memakai enkripsi tujuan itu (chat 1-ke-1 atau grup).
export const forwarder = createForwarder({
  rpc,
  e2ee: { encryptText, encryptFile },
  groups,
  copyFile: copyFileTo,
  deleteRemoteFile,
  notifySent: notifyMessageSent,
})

/** Semua tujuan yang bisa dipilih: grup (nama dibuka di perangkat ini) lalu chat 1-ke-1. */
export const listDestinations = async (): Promise<Destination[]> => {
  const [conversations, rows] = await Promise.all([listConversations({ limit: 200 }), groups.listGroups().catch(() => [])])
  const named = await Promise.all(rows.map(async (group) => ({ group, name: (await groups.groupName(group)) ?? 'Grup' })))
  return destinationsFrom(conversations, named)
}
