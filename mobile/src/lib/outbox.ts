import type { SendResult } from '../../../web/shared/chat-core';
import { account, readSetting, rpc, writeSetting } from './core';

// Antrean pesan teks yang diketik saat offline. Yang disimpan (Keystore HP) hanya parameter RPC yang sudah
// terenkripsi E2EE, bukan teks asli. Dikirim ulang dengan client_msg_id yang sama, jadi aman dari pesan ganda.

export interface QueuedMessage {
  conversationId: string;
  params: {
    p_conversation_id: string;
    p_client_msg_id: string;
    p_kind: string;
    p_ciphertext: string;
    p_nonce: string;
    p_sender_key_version: number;
    p_recipient_key_version: number;
    p_reply_to?: string | null;
  };
  queuedAt: string;
}

const GROUP_SEND_RPC = 'seru24_send_group_message';
const DIRECT_SEND_RPC = 'seru24_send_message';

/** Pesan grup yang diantrekan (ciphertext grup + epoch); dikirim lewat RPC grup, bukan RPC chat 1-ke-1. */
export interface QueuedGroupMessage {
  rpc: typeof GROUP_SEND_RPC;
  conversationId: string;
  params: {
    p_conversation_id: string;
    p_client_msg_id: string;
    p_ciphertext: string;
    p_nonce: string;
    p_sender_key_version: number;
    p_key_epoch: number;
    p_reply_to?: string | null;
  };
  queuedAt: string;
}

type StoredItem = QueuedMessage | QueuedGroupMessage;
const isGroupItem = (item: StoredItem): item is QueuedGroupMessage => 'rpc' in item;

/**
 * Kirim pesan beserta waktu kirim aslinya (offline_sent_at) supaya urutan percakapan tidak bergeser saat sync.
 * Bila server belum punya parameter itu (migrasi belum dijalankan), kirim tanpanya agar pesan tidak tertahan.
 */
export const sendWithOfflineTime = async (
  params: Record<string, unknown>,
  offlineSentAt: string,
  fn: string = DIRECT_SEND_RPC,
): Promise<SendResult> => {
  try {
    return await rpc<SendResult>(fn, { ...params, p_offline_sent_at: offlineSentAt });
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'PGRST202') throw error;
    return rpc<SendResult>(fn, params);
  }
};

type SentListener = (item: QueuedMessage, result: SendResult) => void;
type GroupSentListener = (item: QueuedGroupMessage, result: SendResult) => void;

const listeners = new Set<SentListener>();
const groupListeners = new Set<GroupSentListener>();
let flushing: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const RETRY_MS = 15_000;

const storageKey = () => `outbox.${account.me?.id ?? ''}`;

const load = async (): Promise<StoredItem[]> => {
  if (!account.me?.id) return [];
  try {
    return JSON.parse((await readSetting(storageKey())) ?? '[]') as StoredItem[];
  } catch {
    return [];
  }
};

const save = (items: StoredItem[]) => writeSetting(storageKey(), JSON.stringify(items));

const enqueue = async (item: StoredItem) => {
  const items = await load();
  if (!items.some(x => x.params.p_client_msg_id === item.params.p_client_msg_id)) await save([...items, item]);
  scheduleRetry();
};

export const queueMessage = (item: QueuedMessage) => enqueue(item);

/** Pesan teks grup yang diketik saat offline: hanya ciphertext yang disimpan, dikirim ulang dengan client_msg_id yang sama. */
export const queueGroupMessage = (item: Omit<QueuedGroupMessage, 'rpc'>) => enqueue({ ...item, rpc: GROUP_SEND_RPC });

export const queuedFor = async (conversationId: string) =>
  (await load()).filter((item): item is QueuedMessage => !isGroupItem(item) && item.conversationId === conversationId);

export const queuedGroupFor = async (conversationId: string) =>
  (await load()).filter((item): item is QueuedGroupMessage => isGroupItem(item) && item.conversationId === conversationId);

/** Seperti onQueuedSent, untuk pesan grup. */
export const onGroupQueuedSent = (listener: GroupSentListener) => {
  groupListeners.add(listener);
  return () => {
    groupListeners.delete(listener);
  };
};

/** Dipanggil saat pesan antrean terkirim (atau ditolak server): layar chat memperbarui gelembungnya. */
export const onQueuedSent = (listener: SentListener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Coba kirim lagi beberapa detik kemudian selama masih ada antrean (sinyal bisa kembali kapan saja). */
const scheduleRetry = () => {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    flushOutbox().catch(() => undefined);
  }, RETRY_MS);
};

/** Kirim semua antrean berurutan; berhenti di gangguan jaringan pertama (dicoba lagi nanti). */
export const flushOutbox = (): Promise<void> => {
  flushing ??= (async () => {
    let items = await load();
    while (items.length > 0) {
      const [item] = items;
      let result: SendResult;
      try {
        result = await sendWithOfflineTime(item!.params, item!.queuedAt, isGroupItem(item!) ? GROUP_SEND_RPC : DIRECT_SEND_RPC);
      } catch {
        // gangguan jaringan, atau sesi belum pulih setelah lama offline: pesan tetap di antrean dan dicoba lagi.
        // Hanya penolakan eksplisit server (result.ok = false) yang membuang pesan.
        scheduleRetry();
        return;
      }
      items = items.slice(1);
      await save(items);
      if (isGroupItem(item!)) for (const listener of groupListeners) listener(item, result);
      else for (const listener of listeners) listener(item!, result);
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
};
