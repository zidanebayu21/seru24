import { createForwarder, destinationsFrom, type Destination } from '../../../web/shared/forward-core';
import { deleteRemoteFile, e2ee, groups, listConversations, rpc } from './core';
import { deleteCachedFile, downloadToCache, uploadFile } from './files';
import { notifyMessageSent } from './notify';

// Teruskan pesan / bagikan ke tujuan mana pun memakai enkripsi tujuan itu (chat 1-ke-1 atau grup).
// File diteruskan dengan mengunduh dan mendekripsinya ke cache privat, lalu mengunggah ulang ke tujuan.
export const forwarder = createForwarder({
  rpc,
  e2ee,
  groups,
  copyFile: async (conversationId, file, onProgress) => {
    onProgress?.('Mengunduh…');
    const path = await downloadToCache(file);
    try {
      onProgress?.('Mengunggah…');
      return await uploadFile(conversationId, { uri: `file://${path}`, name: file.name, size: file.size, mime: file.mime });
    } finally {
      void deleteCachedFile(path);
    }
  },
  deleteRemoteFile,
  notifySent: notifyMessageSent,
});

/** Semua tujuan yang bisa dipilih: grup (nama dibuka di perangkat ini) lalu chat 1-ke-1. */
export const listDestinations = async (): Promise<Destination[]> => {
  const [conversations, rows] = await Promise.all([listConversations({ limit: 200 }), groups.listGroups().catch(() => [])]);
  const named = await Promise.all(rows.map(async group => ({ group, name: (await groups.groupName(group)) ?? 'Grup' })));
  return destinationsFrom(conversations, named);
};
