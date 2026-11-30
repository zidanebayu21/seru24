import { createGroupChat } from '#shared/group-chat-core'
import type { GroupMessage } from '#shared/group-core'

export type { GroupChatSnapshot, GroupLine } from '#shared/group-chat-core'

/**
 * Pengendali chat satu grup di web: cache di IndexedDB terenkripsi (sama seperti chat 1-ke-1) dan pin di localStorage.
 * epoch/refreshEpoch dari layar supaya pesan memakai group key yang sedang berlaku.
 */
export const openGroupChat = (
  conversationId: string,
  epoch: { current: () => number; refresh: () => Promise<number> },
) => {
  const userId = () => account.me?.id ?? ''
  return createGroupChat({
    conversationId,
    myId: () => account.me?.id,
    groups,
    rpc,
    store: {
      load: () => loadLocalConversationState<GroupMessage>(userId(), conversationId),
      save: (rows) => saveLocalMessages(userId(), conversationId, rows),
      clear: (upToSeq) => clearLocalConversation(userId(), conversationId, upToSeq),
    },
    kv: {
      get: async (key) => localStorage.getItem(key),
      set: async (key, value) => localStorage.setItem(key, value),
    },
    epoch: epoch.current,
    refreshEpoch: epoch.refresh,
    notifySent: notifyMessageSent,
    deleteRemoteFile,
    pinKeyPrefix: 'seru24:',
  })
}
