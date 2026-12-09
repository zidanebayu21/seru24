const mockSettings = new Map<string, string>();
let mockRpc = jest.fn();

jest.mock('../src/lib/core', () => ({
  account: { me: { id: 'user-1' } },
  readSetting: jest.fn(async (k: string) => mockSettings.get(k) ?? null),
  writeSetting: jest.fn(async (k: string, v: string) => { mockSettings.set(k, v); }),
  rpc: jest.fn((...args) => mockRpc(...args)),
}));

const { flushOutbox, onQueuedSent, queueMessage, queuedFor } = require('../src/lib/outbox');
import type { QueuedMessage } from '../src/lib/outbox';

describe('mobile outbox', () => {
  const dummyItem: QueuedMessage = {
    conversationId: 'conv-1',
    params: {
      p_conversation_id: 'conv-1',
      p_client_msg_id: 'msg-1',
      p_kind: 'text',
      p_ciphertext: 'c-1',
      p_nonce: 'n-1',
      p_sender_key_version: 1,
      p_recipient_key_version: 1,
    },
    queuedAt: new Date().toISOString(),
  };

  beforeEach(() => {
    mockSettings.clear();
    mockRpc = jest.fn();
    jest.clearAllMocks();
  });

  it('mengantrekan pesan dan mengambil antrean per percakapan', async () => {
    await queueMessage(dummyItem);
    await queueMessage(dummyItem);

    const forConv1 = await queuedFor('conv-1');
    expect(forConv1).toHaveLength(1);
    expect(forConv1[0]?.params.p_client_msg_id).toBe('msg-1');

    const forConv2 = await queuedFor('conv-2');
    expect(forConv2).toHaveLength(0);
  });

  it('mengirim antrean pesan lewat rpc dan memicu listener', async () => {
    await queueMessage(dummyItem);
    mockRpc.mockResolvedValueOnce({ ok: true, id: 'server-msg-1' });

    let sentResult: any = null;
    const unsub = onQueuedSent((item: QueuedMessage, res: unknown) => {
      sentResult = { item, res };
    });

    await flushOutbox();

    // waktu kirim asli (saat diantrekan) ikut dikirim agar urutan percakapan tidak bergeser
    expect(mockRpc).toHaveBeenCalledWith('seru24_send_message', { ...dummyItem.params, p_offline_sent_at: dummyItem.queuedAt });
    expect(sentResult).toBeTruthy();
    expect(sentResult.res.ok).toBe(true);

    const remaining = await queuedFor('conv-1');
    expect(remaining).toHaveLength(0);

    unsub();
  });

  it('menahan pesan di antrean bila jaringan gagal (rpc error)', async () => {
    await queueMessage(dummyItem);
    mockRpc.mockRejectedValueOnce(new Error('Network disconnected'));

    await flushOutbox();

    const remaining = await queuedFor('conv-1');
    expect(remaining).toHaveLength(1);
  });
});

describe('sendWithOfflineTime', () => {
  it('mengirim ulang tanpa p_offline_sent_at bila server belum punya parameternya (PGRST202)', async () => {
    mockRpc.mockRejectedValueOnce({ code: 'PGRST202' }).mockResolvedValueOnce({ ok: true });
    const { sendWithOfflineTime } = require('../src/lib/outbox');
    const result = await sendWithOfflineTime({ p_client_msg_id: 'm' }, '2026-11-20T09:00:00.000Z');
    expect(result.ok).toBe(true);
    expect(mockRpc).toHaveBeenLastCalledWith('seru24_send_message', { p_client_msg_id: 'm' });
  });

  it('melempar error lain apa adanya', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Network disconnected'));
    const { sendWithOfflineTime } = require('../src/lib/outbox');
    await expect(sendWithOfflineTime({}, '2026-11-20T09:00:00.000Z')).rejects.toThrow('Network disconnected');
  });
});

describe('outbox pesan grup', () => {
  const groupItem = {
    conversationId: 'grp-1',
    params: {
      p_conversation_id: 'grp-1',
      p_client_msg_id: 'g-msg-1',
      p_ciphertext: 'gc-1',
      p_nonce: 'gn-1',
      p_sender_key_version: 1,
      p_key_epoch: 2,
    },
    queuedAt: '2026-12-09T09:00:00.000Z',
  };

  beforeEach(() => {
    mockSettings.clear();
    mockRpc = jest.fn();
    jest.clearAllMocks();
  });

  it('antrean grup terpisah dari antrean chat 1-ke-1 dan tidak dobel', async () => {
    const { queueGroupMessage, queuedGroupFor, queuedFor } = require('../src/lib/outbox');
    await queueGroupMessage(groupItem);
    await queueGroupMessage(groupItem);

    expect(await queuedGroupFor('grp-1')).toHaveLength(1);
    expect(await queuedGroupFor('grp-2')).toHaveLength(0);
    expect(await queuedFor('grp-1')).toHaveLength(0); // chat 1-ke-1 tidak ikut melihat pesan grup
  });

  it('flush mengirim lewat RPC grup dengan waktu asli dan memberi tahu pendengar grup saja', async () => {
    const { queueGroupMessage, flushOutbox, onGroupQueuedSent, onQueuedSent, queuedGroupFor } = require('../src/lib/outbox');
    await queueGroupMessage(groupItem);
    mockRpc.mockResolvedValueOnce({ ok: true, id: 'srv-g1', seq: 5 });
    const groupSent = jest.fn();
    const directSent = jest.fn();
    const stopGroup = onGroupQueuedSent(groupSent);
    const stopDirect = onQueuedSent(directSent);

    await flushOutbox();

    expect(mockRpc).toHaveBeenCalledWith('seru24_send_group_message', { ...groupItem.params, p_offline_sent_at: groupItem.queuedAt });
    expect(groupSent).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'grp-1' }), { ok: true, id: 'srv-g1', seq: 5 });
    expect(directSent).not.toHaveBeenCalled();
    expect(await queuedGroupFor('grp-1')).toHaveLength(0);
    stopGroup();
    stopDirect();
  });

  it('gangguan jaringan: pesan grup tetap di antrean', async () => {
    const { queueGroupMessage, flushOutbox, queuedGroupFor } = require('../src/lib/outbox');
    await queueGroupMessage(groupItem);
    mockRpc.mockRejectedValueOnce(new TypeError('Network request failed'));

    await flushOutbox();

    expect(await queuedGroupFor('grp-1')).toHaveLength(1);
  });
});
