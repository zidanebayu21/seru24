import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, Share, Text, TextInput, View } from 'react-native';
import { formatTime, type FoundUser } from '../../../web/shared/chat-core';
import type { GroupMember, GroupMessage, GroupResult, GroupRole, GroupSummary } from '../../../web/shared/group-core';
import { API_BASE_URL } from '../env';
import { account, groups, inbox, rpc } from '../lib/core';
import { Button } from '../components/Button';
import { colors, themed, ui } from '../theme';

interface Props {
  groupId: string;
  onBack: () => void;
}

interface Line {
  id: string;
  seq: number;
  mine: boolean;
  sender: string;
  text: string;
  time: string;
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
};

const explain = (res: GroupResult, fallback: string) => GROUP_ERRORS[res.code ?? ''] ?? fallback;

export const GroupScreen = ({ groupId, onBack }: Props) => {
  const [group, setGroup] = useState<GroupSummary | null>(null);
  const [title, setTitle] = useState('Grup');
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [requests, setRequests] = useState<Array<{ user_id: string; username: string; display_name: string }>>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState(false);
  const [newName, setNewName] = useState('');
  const [addQuery, setAddQuery] = useState('');
  const membersRef = useRef<GroupMember[]>([]);
  const linesRef = useRef<Line[]>([]);
  membersRef.current = members;
  linesRef.current = lines;

  const isAdmin = group?.role === 'owner' || group?.role === 'admin';
  const isOwner = group?.role === 'owner';

  const label = (userId: string | null) => {
    const m = membersRef.current.find(x => x.user_id === userId);
    return m ? m.display_name || `@${m.username}` : 'Mantan anggota';
  };

  const toLine = async (m: GroupMessage): Promise<Line | null> => {
    const text = await groups.decryptText(m);
    if (text === null) return null;
    return {
      id: m.id,
      seq: m.seq,
      mine: m.sender_id === account.me?.id,
      sender: label(m.sender_id),
      text,
      time: formatTime(m.offline_sent_at ?? m.created_at),
    };
  };

  const loadInfo = useCallback(async () => {
    const current = await groups.getGroup(groupId);
    setGroup(current);
    setTitle((await groups.groupName(current)) ?? 'Grup (kunci tidak tersedia)');
    const list = await groups.getMembers(groupId);
    membersRef.current = list;
    setMembers(list);
    const admin = current.role === 'owner' || current.role === 'admin';
    setRequests(admin ? await groups.listJoinRequests(groupId) : []);
  }, [groupId]);

  const loadMessages = useCallback(
    async (afterSeq?: number) => {
      const rows = await groups.fetchMessages(groupId, { afterSeq, limit: 50 });
      const ordered = afterSeq === undefined ? [...rows].reverse() : rows;
      const fresh = (await Promise.all(ordered.map(toLine))).filter((l): l is Line => l !== null);
      setLines(prev => (afterSeq === undefined ? fresh : [...prev, ...fresh.filter(l => !prev.some(x => x.id === l.id))]));
      const last = rows.reduce((max, r) => Math.max(max, r.seq), 0);
      if (last > 0) void rpc('seru24_mark_read', { p_conversation_id: groupId, p_seq: last }).catch(() => undefined);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groupId],
  );

  const lastSeq = () => linesRef.current.at(-1)?.seq ?? 0;

  useEffect(() => {
    loadInfo()
      .then(() => loadMessages())
      .catch(() => setError('Gagal memuat grup'));
    const stop = inbox.onInbox((event, payload) => {
      if (payload.conversation_id !== groupId) return;
      if (event === 'group_update') void loadInfo().then(() => loadMessages(lastSeq())).catch(() => undefined);
      else if (event === 'message_new') void loadMessages(lastSeq()).catch(() => undefined);
    });
    return () => {
      stop();
      groups.resetGroups();
    };
  }, [groupId, loadInfo, loadMessages]);

  const run = async (action: () => Promise<GroupResult>, fallback: string, done = '') => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const res = await action();
      if (res.ok) {
        setInfo(done);
        await loadInfo();
      } else {
        setError(explain(res, fallback));
      }
      return res.ok;
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || !group) return;
    setError('');
    setBusy(true);
    try {
      let epoch = group.key_epoch;
      for (let attempt = 0; attempt < 2; attempt++) {
        const params = await groups.encryptText(groupId, epoch, text);
        const res = await rpc<GroupResult>('seru24_send_group_message', params);
        if (res.ok) {
          setDraft('');
          await loadMessages(lastSeq());
          return;
        }
        if (res.code !== 'stale_epoch') {
          setError(explain(res, 'Pesan gagal terkirim'));
          return;
        }
        // epoch berubah saat mengetik: ambil epoch terbaru lalu coba sekali lagi
        epoch = (await groups.getGroup(groupId)).key_epoch;
      }
      setError(explain({ ok: false, code: 'stale_epoch' }, 'Pesan gagal terkirim'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Pesan gagal terkirim');
    } finally {
      setBusy(false);
    }
  };

  const addByUsername = async () => {
    const username = addQuery.trim().toLowerCase().replace(/^@/, '');
    if (!username) return;
    const [user] = await rpc<FoundUser[]>('seru24_search_user', { p_username: username }).catch(() => [] as FoundUser[]);
    if (!user) {
      setError('Pengguna tidak ditemukan');
      return;
    }
    if (await run(() => groups.addMember(groupId, user.id), 'Gagal menambah anggota', 'Anggota ditambahkan')) setAddQuery('');
  };

  const shareInvite = async () => {
    const res = await groups.createInvite(groupId, { expiresInSeconds: 86400, maxUses: 20 });
    if (res.ok && res.invite) {
      await Share.share({ message: `${API_BASE_URL}/grup/gabung#${res.invite.token}` }).catch(() => undefined);
    } else {
      setError(explain(res, 'Gagal membuat link'));
    }
  };

  const rename = async () => {
    if (await run(() => groups.rename(groupId, newName), 'Gagal mengganti nama', 'Nama diganti')) setNewName('');
  };

  const decide = async (userId: string, approve: boolean) => {
    if (approve) {
      await run(() => groups.addMember(groupId, userId), 'Gagal menyetujui', 'Anggota disetujui');
    } else {
      await groups.rejectJoin(groupId, userId);
      await loadInfo();
    }
  };

  const leave = async () => {
    if (await run(() => groups.leave(groupId), 'Gagal keluar dari grup')) onBack();
  };

  const memberActions = (m: GroupMember) => {
    if (m.user_id === account.me?.id || m.role === 'owner') return null;
    const role: GroupRole = m.role === 'admin' ? 'member' : 'admin';
    return (
      <View style={[ui.row, { flexWrap: 'wrap' }]}>
        {isOwner ? <Button label={m.role === 'admin' ? 'Cabut admin' : 'Jadikan admin'} variant="plain" busy={busy} onPress={() => void run(() => groups.setRole(groupId, m.user_id, role), 'Gagal mengubah peran', 'Peran diubah')} /> : null}
        {isOwner ? <Button label="Pindah pemilik" variant="plain" busy={busy} onPress={() => void run(() => groups.setRole(groupId, m.user_id, 'owner'), 'Gagal memindahkan pemilik', 'Kepemilikan dipindahkan')} /> : null}
        {isAdmin && (isOwner || m.role === 'member') ? <Button label="Keluarkan" variant="danger" busy={busy} onPress={() => void run(() => groups.removeMember(groupId, m.user_id), 'Gagal mengeluarkan anggota', 'Anggota dikeluarkan dan kunci diganti')} /> : null}
      </View>
    );
  };

  return (
    <View style={[ui.screen, { padding: 16, gap: 10 }]}>
      <View style={[ui.row, { justifyContent: 'space-between' }]}>
        <View style={[ui.row, { flex: 1 }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Kembali" onPress={onBack}>
            <Text style={{ fontSize: 24, color: colors.text }}>←</Text>
          </Pressable>
          <Text numberOfLines={1} style={[styles.title, { flex: 1 }]}>{title}</Text>
        </View>
        <Button label={panel ? 'Tutup' : 'Info'} variant="plain" onPress={() => setPanel(v => !v)} />
      </View>

      {panel && group ? (
        <View style={[ui.card, { maxHeight: '60%' }]}>
          <FlatList
            data={members}
            keyExtractor={m => m.user_id}
            ListHeaderComponent={
              <View style={{ gap: 8, paddingBottom: 8 }}>
                {group.rotation_needed && isAdmin ? (
                  <Text style={ui.notice}>Ada anggota yang keluar. Ganti kunci grup agar ia tidak bisa membaca pesan baru.</Text>
                ) : null}
                <Text style={{ color: colors.text, fontWeight: '600' }}>{group.member_count} anggota</Text>
              </View>
            }
            renderItem={({ item }) => (
              <View style={{ gap: 6, paddingVertical: 6 }}>
                <Text style={{ color: colors.text }}>
                  {item.display_name || `@${item.username}`} <Text style={ui.muted}>@{item.username} · {item.role}</Text>
                </Text>
                {memberActions(item)}
              </View>
            )}
            ListFooterComponent={
              <View style={{ gap: 8, paddingTop: 8 }}>
                {isAdmin ? (
                  <>
                    <View style={ui.row}>
                      <TextInput style={[ui.input, { flex: 1 }]} value={addQuery} onChangeText={setAddQuery} placeholder="Tambah lewat username" placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} maxLength={31} />
                      <Button label="Tambah" variant="plain" busy={busy} onPress={addByUsername} />
                    </View>
                    <View style={ui.row}>
                      <TextInput style={[ui.input, { flex: 1 }]} value={newName} onChangeText={setNewName} placeholder="Ganti nama grup" placeholderTextColor={colors.muted} maxLength={100} />
                      <Button label="Ganti" variant="plain" busy={busy} disabled={!newName.trim()} onPress={rename} />
                    </View>
                    <View style={[ui.row, { flexWrap: 'wrap' }]}>
                      <Button label="Bagikan link undangan" variant="plain" busy={busy} onPress={() => void shareInvite()} />
                      <Button label="Ganti kunci grup" variant="plain" busy={busy} onPress={() => void run(() => groups.rotateKey(groupId), 'Gagal merotasi kunci', 'Kunci grup diganti')} />
                    </View>
                    {requests.length ? <Text style={{ color: colors.text, fontWeight: '600' }}>Permintaan bergabung</Text> : null}
                    {requests.map(r => (
                      <View key={r.user_id} style={[ui.row, { justifyContent: 'space-between' }]}>
                        <Text style={{ color: colors.text, flex: 1 }} numberOfLines={1}>{r.display_name || `@${r.username}`}</Text>
                        <Button label="Setujui" busy={busy} onPress={() => void decide(r.user_id, true)} />
                        <Button label="Tolak" variant="plain" busy={busy} onPress={() => void decide(r.user_id, false)} />
                      </View>
                    ))}
                  </>
                ) : null}
                <Button label="Keluar dari grup" variant="danger" busy={busy} onPress={() => void leave()} />
              </View>
            }
          />
        </View>
      ) : null}

      <FlatList
        style={{ flex: 1 }}
        data={lines}
        keyExtractor={l => l.id}
        ListEmptyComponent={<Text style={[ui.muted, { textAlign: 'center', paddingVertical: 24 }]}>Belum ada pesan.</Text>}
        renderItem={({ item }) => (
          <View style={[styles.bubble, item.mine ? styles.mine : null]}>
            {!item.mine ? <Text style={styles.who}>{item.sender}</Text> : null}
            <Text style={{ color: colors.text }}>{item.text}</Text>
            <Text style={styles.time}>{item.time}</Text>
          </View>
        )}
      />

      {info ? <Text style={ui.muted}>{info}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <View style={ui.row}>
        <TextInput
          style={[ui.input, { flex: 1 }]}
          value={draft}
          onChangeText={setDraft}
          placeholder="Tulis pesan"
          placeholderTextColor={colors.muted}
          maxLength={4000}
          multiline
          accessibilityLabel="Pesan"
        />
        <Button label="Kirim" onPress={send} busy={busy} disabled={!draft.trim()} />
      </View>
    </View>
  );
};

const styles = themed(() => ({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, letterSpacing: -0.4 },
  bubble: {
    alignSelf: 'flex-start',
    maxWidth: '80%',
    gap: 2,
    marginVertical: 3,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: `${colors.accent}22` },
  who: { fontSize: 12, fontWeight: '700', color: colors.accent },
  time: { fontSize: 11, color: colors.muted, alignSelf: 'flex-end' },
}));
