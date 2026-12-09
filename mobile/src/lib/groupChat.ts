import { createGroupChat } from '../../../web/shared/group-chat-core';
import type { GroupMessage } from '../../../web/shared/group-core';
import { clearLocalConversation, loadLocalConversationState, saveLocalMessages } from './chatStorage';
import { account, deleteRemoteFile, groups, isOnline, readSetting, rpc, writeSetting } from './core';
import { notifyMessageSent } from './notify';
import { onGroupQueuedSent, queueGroupMessage, queuedGroupFor, type QueuedGroupMessage } from './outbox';
import { isNetworkError } from '../../../web/shared/session-core';

export type { GroupChatSnapshot, GroupLine } from '../../../web/shared/group-chat-core';

/**
 * Pengendali chat satu grup di HP: cache terenkripsi di penyimpanan lokal (sama seperti chat 1-ke-1) dan pin di
 * secure storage. epoch/refresh dari layar supaya pesan memakai group key yang sedang berlaku.
 */
export const openGroupChat = (conversationId: string, epoch: { current: () => number; refresh: () => Promise<number> }) => {
  const userId = () => account.me?.id ?? '';
  return createGroupChat({
    conversationId,
    myId: () => account.me?.id,
    groups,
    rpc,
    store: {
      load: () => loadLocalConversationState<GroupMessage>(userId(), conversationId),
      save: rows => saveLocalMessages(userId(), conversationId, rows),
      clear: upToSeq => clearLocalConversation(userId(), conversationId, upToSeq),
    },
    kv: { get: name => readSetting(name), set: (name, value) => writeSetting(name, value) },
    epoch: epoch.current,
    refreshEpoch: epoch.refresh,
    notifySent: notifyMessageSent,
    deleteRemoteFile,
    offline: {
      isOnline,
      isNetworkError,
      add: item => queueGroupMessage({ conversationId, params: item.params as QueuedGroupMessage['params'], queuedAt: item.queuedAt }),
      pending: () => queuedGroupFor(conversationId),
      onSent: listener => onGroupQueuedSent(listener),
    },
  });
};
