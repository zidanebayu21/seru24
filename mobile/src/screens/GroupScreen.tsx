import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, FlatList, KeyboardAvoidingView, Platform, Pressable, Share, Text, TextInput, View } from 'react-native';
import { MAX_TEXT_LENGTH } from '../../../web/shared/crypto';
import { createTransferMeter, isPreviewableImage, isVoiceFile, splitByFileLimit } from '../../../web/shared/file-core';
import { SCHEDULE_ERRORS, formatScheduleTime, scheduledFailureText, validateScheduleTime } from '../../../web/shared/schedule-core';
import { bubbleStatus, formatClock, formatDayLabel, formatTime, isSameDay, replySnippet, type FoundUser } from '../../../web/shared/chat-core';
import type { GroupMember, GroupResult, GroupRole, GroupSummary } from '../../../web/shared/group-core';
import { MAX_PINS } from '../../../web/shared/pin-core';
import { searchMessages } from '../../../web/shared/search-core';
import { API_BASE_URL } from '../env';
import { account, groups, inbox, isOnline, onOnlineChange, openGroupPresence, readSetting, rpc, writeSetting } from '../lib/core';
import { EMPTY_GROUP_PRESENCE, groupPresenceLabel, type GroupPresence } from '../../../web/shared/group-presence-core';
import { openGroupChat, type GroupChatSnapshot, type GroupLine } from '../lib/groupChat';
import { useDraft } from '../lib/draft';
import { Button } from '../components/Button';
import { FileCard } from '../components/FileCard';
import { AttachMenu, type AttachKind } from '../components/AttachMenu';
import { ForwardSheet } from '../components/ForwardSheet';
import { discardIfTemporary, pickAttachments } from '../lib/attach';
import { MenuItem, PopupMenu } from '../components/PopupMenu';
import { RecordingBar } from '../components/RecordingBar';
import { clearShared, type PendingShare } from '../lib/share';
import type { ForwardPayload } from '../../../web/shared/forward-core';
import { UserSuggest } from '../components/UserSuggest';
import { useVoiceRecorder } from '../lib/useVoiceRecorder';
import { ImagePreview, releaseImagePreviews } from '../components/ImagePreview';
import { ScheduleSheet } from '../components/ScheduleSheet';
import { pickScheduleAttachment, useScheduleAttachment, type ScheduleAttachment } from '../lib/scheduleAttachment';
import { useKeyboardStick } from '../lib/useKeyboardStick';
import { VoiceBubble } from '../components/VoiceBubble';
import { onVoiceState, pauseVoice, playVoice, resumeVoice, stopVoice, type VoiceState } from '../lib/audio';
import { deleteCachedFile, downloadFile, findSavedFile, openSavedFile, uploadFile, type PickedFile } from '../lib/files';
import { colors, themed, ui } from '../theme';

interface Props {
  groupId: string;
  onBack: () => void;
  /** Isi "Bagikan ke seru24" untuk dikirim dari layar ini: teks jadi draf, file langsung diunggah. */
  share?: PendingShare;
}

const GROUP_ERRORS: Record<string, string> = {
  forbidden: 'Anda tidak punya izin untuk aksi ini',
  not_member: 'Anda bukan anggota grup ini',
  epoch_conflict: 'Kunci grup baru saja berubah, coba lagi',
  stale_key: 'Kunci salah satu anggota berubah, coba lagi',
  unavailable: 'Pengguna tidak bisa ditambahkan (diblokir atau tidak aktif)',
  already_member: 'Pengguna sudah menjadi anggota',
  group_full: 'Grup sudah penuh',
  owner_must_transfer: 'Pindahkan kepemilikan ke anggota lain sebelum keluar',
  member_mismatch: 'Daftar anggota berubah, coba lagi',
  rate_limited: 'Terlalu sering, coba lagi nanti',
};

const REPORT_REASONS = [
  { value: 'spam', label: 'Spam' },
  { value: 'abuse', label: 'Pelecehan' },
  { value: 'scam', label: 'Penipuan' },
  { value: 'other', label: 'Lainnya' },
];

const EMPTY: GroupChatSnapshot = { lines: [], pins: [], pinKeys: [], pinFull: false, hasOlder: false, loadingOlder: false, ready: false, scheduled: [], readSeq: 0 };
const TOP_LOAD_PX = 80;
/** Setelah gulir otomatis, event gulir selama jeda ini tidak dipakai untuk menentukan apakah pembaca masih di bawah. */
const AUTO_SCROLL_QUIET_MS = 400;

const explain = (res: GroupResult, fallback: string) => GROUP_ERRORS[res.code ?? ''] ?? fallback;

interface DownloadState {
  progress: string;
  fraction?: number;
  savedUri: string | null;
}

const SAVED_NOTE = 'Tersimpan di Download/seru24';

export const GroupScreen = ({ groupId, onBack, share }: Props) => {
  const [group, setGroup] = useState<GroupSummary | null>(null);
  const [title, setTitle] = useState('Grup');
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [requests, setRequests] = useState<Array<{ user_id: string; username: string; display_name: string }>>([]);
  const [snap, setSnap] = useState<GroupChatSnapshot>(EMPTY);
  const [draft, setDraft] = useState('');
  const [voice, setVoice] = useState<VoiceState | null>(null);
  const [actionsFor, setActionsFor] = useState<GroupLine | null>(null);
  const [forwardPayload, setForwardPayload] = useState<ForwardPayload | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const scheduleFile = useScheduleAttachment();
  // tombol ⏰ saat kotak tulis kosong: lampiran yang dipilih dijadwalkan, bukan langsung dikirim
  const [attachForSchedule, setAttachForSchedule] = useState(false);
  const [presenceState, setPresenceState] = useState<GroupPresence>(EMPTY_GROUP_PRESENCE);
  const presenceRef = useRef<ReturnType<typeof openGroupPresence>>(null);
  const [changedKeys, setChangedKeys] = useState<string[]>([]);
  const [online, setOnlineState] = useState(isOnline());
  const [downloads, setDownloads] = useState<Record<string, DownloadState>>({});
  useDraft(groupId, draft, setDraft);
  const [replyingTo, setReplyingTo] = useState<GroupLine | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [reportTarget, setReportTarget] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchPool, setSearchPool] = useState<GroupLine[]>([]);
  const [flashKey, setFlashKey] = useState('');
  const listRef = useRef<FlatList<GroupLine>>(null);
  const groupRef = useRef<GroupSummary | null>(null);
  const stickRef = useRef(true);
  const contentHeightRef = useRef(0);
  const listHeightRef = useRef(0);
  const autoScrollUntilRef = useRef(0);
  groupRef.current = group;

  const isAdmin = group?.role === 'owner' || group?.role === 'admin';
  const isOwner = group?.role === 'owner';

  const loadInfo = useCallback(async () => {
    const current = await groups.getGroup(groupId);
    setGroup(current);
    groupRef.current = current;
    const admin = current.role === 'owner' || current.role === 'admin';
    // keempatnya hanya butuh `current`: dijalankan bersamaan (bukan berurutan) supaya grup terbuka dalam ~2 putaran jaringan
    const [name, list, changed, pending] = await Promise.all([
      groups.groupName(current).then(value => {
        const shown = value ?? 'Grup (kunci tidak tersedia)';
        setTitle(shown);
        return shown;
      }),
      groups.getMembers(groupId).then(value => {
        setMembers(value);
        return value;
      }),
      groups.changedMemberKeys(groupId).catch(() => []),
      admin ? groups.listJoinRequests(groupId) : Promise.resolve([]),
    ]);
    setChangedKeys(changed);
    setRequests(pending);
    // judul dan anggota terakhir disimpan di perangkat supaya grup yang pernah dibuka tampil lengkap tanpa jaringan
    void writeSetting(`group.meta.${account.me?.id}.${groupId}`, JSON.stringify({ title: name, members: list }));
    return list;
  }, [groupId]);

  const chat = useMemo(
    () =>
      openGroupChat(groupId, {
        current: () => groupRef.current?.key_epoch ?? 0,
        refresh: async () => {
          await loadInfo();
          return groupRef.current?.key_epoch ?? 0;
        },
      }),
    [groupId, loadInfo],
  );

  // memakai tinggi isi asli dari tata letak (bukan perkiraan FlatList yang meleset saat gelembung belum terukur)
  const jumpToEnd = useCallback(() => {
    autoScrollUntilRef.current = Date.now() + AUTO_SCROLL_QUIET_MS;
    const offset = contentHeightRef.current - listHeightRef.current;
    if (offset > 0) listRef.current?.scrollToOffset({ offset, animated: false });
    else listRef.current?.scrollToEnd({ animated: false });
  }, []);
  const scrollToEnd = useCallback(() => setTimeout(jumpToEnd, 60), [jumpToEnd]);
  // keyboard muncul menyusutkan daftar: pesan terakhir tidak boleh tertutup bila pembaca sedang di bawah
  useKeyboardStick(() => stickRef.current, jumpToEnd);

  useEffect(() => {
    const stopSnapshot = chat.subscribe(setSnap);
    // cache pesan, kunci grup, judul, dan anggota tampil tanpa menunggu jaringan
    void readSetting(`group.meta.${account.me?.id}.${groupId}`).then(raw => {
      if (!raw || groupRef.current) return; // info dari server sudah masuk: lebih baru dari cache
      try {
        const meta = JSON.parse(raw) as { title: string; members: GroupMember[] };
        setTitle(meta.title);
        setMembers(meta.members);
        return chat.setMembers(meta.members);
      } catch {
        // cache rusak: diabaikan
      }
    });
    loadInfo().then(list => chat.setMembers(list)).catch(() => undefined);
    chat.init().then(scrollToEnd).catch(() => setError('Gagal memuat grup'));
    const stop = inbox.onInbox((event, payload) => {
      if (payload.conversation_id !== groupId) return;
      if (event === 'group_update') {
        void loadInfo().then(list => chat.setMembers(list)).then(() => chat.resync()).catch(() => undefined);
        return;
      }
      if (event === 'message_new' && typeof payload.sender_id === 'string') presenceRef.current?.clearTyping(payload.sender_id);
      void chat.onRealtime(event, payload).then(() => (stickRef.current && event === 'message_new' ? scrollToEnd() : undefined)).catch(() => undefined);
    });
    return () => {
      stop();
      stopSnapshot();
      chat.dispose();
      groups.resetGroups();
    };
  }, [groupId, chat, loadInfo, scrollToEnd]);

  const send = async () => {
    const text = draft.trim();
    if (!text || !groupRef.current) return;
    setError('');
    const replyTo = replyingTo?.id ?? null;
    setDraft('');
    setReplyingTo(null);
    stickRef.current = true;
    const sending = chat.send(text, replyTo);
    scrollToEnd();
    await sending;
    scrollToEnd();
  };

  useEffect(() => onOnlineChange(setOnlineState), []);

  // anggota yang online / mengetik (channel conv:<id>)
  useEffect(() => {
    presenceRef.current = openGroupPresence(groupId, setPresenceState);
    return () => {
      presenceRef.current?.close();
      presenceRef.current = null;
    };
  }, [groupId]);

  // pemutar pesan suara (modul native) dan file sementara pratinjau gambar dibersihkan saat layar ditutup
  useEffect(() => {
    const stop = onVoiceState(setVoice);
    return () => {
      stop();
      stopVoice();
      releaseImagePreviews();
    };
  }, []);

  const toggleVoice = async (line: GroupLine) => {
    const file = line.file;
    if (!file) return;
    if (voice?.id === file.id && voice.state === 'playing') return pauseVoice();
    if (voice?.id === file.id && voice.state === 'paused') return resumeVoice();
    setVoice({ id: file.id, state: 'loading', positionMs: 0, durationMs: 0 });
    try {
      await playVoice(file);
    } catch {
      setVoice(null);
      setError('Pesan suara gagal dimuat');
    }
  };

  const openSchedule = (attachment: ScheduleAttachment | null = null) => {
    if ((!attachment && !draft.trim()) || !groupRef.current) {
      if (attachment) discardIfTemporary(attachment.file);
      return;
    }
    scheduleFile.hold(attachment);
    setScheduleError('');
    setScheduleOpen(true);
  };

  const closeSchedule = () => {
    if (scheduleBusy) return;
    setScheduleOpen(false);
    scheduleFile.release();
  };

  /** Jadwalkan draf: dienkripsi dengan group key epoch aktif; server melepasnya pada waktunya. */
  const confirmSchedule = async (at: Date) => {
    if (scheduleBusy) return;
    const problem = validateScheduleTime(at, new Date());
    if (problem) {
      setScheduleError(SCHEDULE_ERRORS[problem] ?? '');
      return;
    }
    const attachment = scheduleFile.attachment;
    const replyTo = replyingTo?.id ?? null;
    setScheduleBusy(true);
    setScheduleError('');
    try {
      const meter = createTransferMeter('Mengunggah');
      const result = attachment
        ? await chat.scheduleFile(
          () => uploadFile(groupId, attachment.file, (done, total) => scheduleFile.setProgress(meter(done, total).label)),
          at,
          replyTo,
        )
        : await chat.schedule(draft, at, replyTo);
      if (!result.ok) {
        setScheduleError(SCHEDULE_ERRORS[result.code ?? ''] ?? 'Gagal menjadwalkan pesan');
        return;
      }
      if (attachment) scheduleFile.release();
      else setDraft('');
      setReplyingTo(null);
      setScheduleOpen(false);
      setInfo('Pesan dijadwalkan');
    } catch (e) {
      setScheduleError(e instanceof Error && e.message ? e.message : 'Gagal menjadwalkan pesan');
    } finally {
      scheduleFile.setProgress('');
      setScheduleBusy(false);
    }
  };

  const cancelScheduled = (scheduleId: string) =>
    Alert.alert('Batalkan pesan terjadwal?', undefined, [
      { text: 'Tidak', style: 'cancel' },
      { text: 'Batalkan', style: 'destructive', onPress: () => void chat.cancelScheduled(scheduleId) },
    ]);

  const onDraftChange = (text: string) => {
    setDraft(text);
    if (text) presenceRef.current?.notifyTyping();
  };

  const presenceLine = groupPresenceLabel(presenceState, userId => {
    const member = members.find(m => m.user_id === userId);
    return member ? member.display_name || `@${member.username}` : 'anggota';
  });

  /** Dokumen dikirim satu per satu: enkripsi + unggah per potongan, lalu pesan berisi kunci file (terenkripsi grup). */
  const sendPickedFiles = async (picked: PickedFile[], label?: string) => {
    if (!groupRef.current || picked.length === 0) return;
    const { allowed, message } = splitByFileLimit(picked);
    if (message) Alert.alert('File terlalu besar', message);
    const replyTo = replyingTo?.id ?? null;
    if (allowed.length) setReplyingTo(null);
    stickRef.current = true;
    for (const file of allowed) {
      const sending = chat.sendFile(file.name, async onProgress => {
        const meter = createTransferMeter('Mengunggah');
        onProgress('Mengenkripsi…');
        return uploadFile(groupId, file, (done, total) => onProgress(meter(done, total).label));
      }, replyTo, label ?? (isVoiceFile({ mime: file.mime }) ? '🎤 Pesan suara' : undefined));
      scrollToEnd();
      await sending;
    }
    scrollToEnd();
  };

  const attachFiles = async (kind: AttachKind) => {
    if (!groupRef.current) return;
    if (!isOnline()) {
      setError('Butuh koneksi untuk mengirim dokumen');
      return;
    }
    setError('');
    try {
      if (attachForSchedule) {
        setAttachForSchedule(false);
        const chosen = await pickScheduleAttachment(kind);
        if (chosen) openSchedule(chosen);
        return;
      }
      const picked = await pickAttachments(kind);
      await sendPickedFiles(picked);
      picked.forEach(discardIfTemporary);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Lampiran gagal diambil');
    }
  };

  // pesan suara: direkam di HP, dikirim lewat jalur dokumen terenkripsi yang sama
  const recorder = useVoiceRecorder(file => sendPickedFiles([file], '🎤 Pesan suara'), setError);

  // isi "Bagikan ke seru24": diproses sekali begitu info grup siap; teks jadi draf, file diunggah lalu salinannya dihapus
  const shareHandled = useRef(false);
  useEffect(() => {
    if (!share || shareHandled.current || !group) return;
    shareHandled.current = true;
    if (share.text) setDraft(share.text.slice(0, MAX_TEXT_LENGTH));
    if (share.skipped > 0) setError(`${share.skipped} file dilewati (terlalu besar atau tidak terbaca)`);
    void (async () => {
      await sendPickedFiles(share.files);
      share.files.forEach(file => void deleteCachedFile(file.uri.replace(/^file:\/\//, '')));
      void clearShared();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group]);

  const patchDownload = (key: string, patch: Partial<DownloadState>) =>
    setDownloads(current => ({ ...current, [key]: { ...(current[key] ?? { progress: '', savedUri: null }), ...patch } }));

  /** Sudah tersimpan di HP: langsung buka; bila filenya sudah dihapus dari HP, unduh ulang. */
  const openOrDownload = async (line: GroupLine) => {
    const file = line.file;
    if (!file) return;
    const state = downloads[line.key];
    if (state?.savedUri) {
      const still = await findSavedFile(file.id);
      if (still) {
        await openSavedFile(still, file.mime).catch(() => setError('Tidak ada aplikasi untuk membuka file ini'));
        return;
      }
    } else if (state?.progress) {
      return;
    }
    patchDownload(line.key, { savedUri: null, progress: 'Mengunduh…', fraction: undefined });
    try {
      const meter = createTransferMeter('Mengunduh');
      const uri = await downloadFile(file, (done, total) => {
        const { label, fraction } = meter(done, total);
        patchDownload(line.key, { progress: label, fraction });
      });
      patchDownload(line.key, { progress: SAVED_NOTE, savedUri: uri, fraction: undefined });
    } catch {
      patchDownload(line.key, { progress: '', fraction: undefined });
      setError('Dokumen gagal diunduh');
    }
  };

  const showActions = (line: GroupLine) => {
    if (!line.id || line.pending || line.deleted) return;
    setActionsFor(line);
  };

  const confirmRemove = (line: GroupLine) =>
    Alert.alert('Hapus pesan?', 'Berlaku untuk semua anggota dan tidak bisa dibatalkan.', [
      { text: 'Batal', style: 'cancel' },
      { text: 'Hapus', style: 'destructive', onPress: () => void chat.remove(line.key).then(ok => (ok ? undefined : setError('Pesan gagal dihapus'))) },
    ]);

  const confirmClear = () =>
    Alert.alert('Hapus riwayat grup?', 'Hanya di HP ini. Pesan di server dan di perangkat lain tidak ikut terhapus.', [
      { text: 'Batal', style: 'cancel' },
      { text: 'Hapus', style: 'destructive', onPress: () => void chat.clearLocal() },
    ]);

  // ---- cari dan lompat (hanya di perangkat) ----
  const searchHits = useMemo(() => (searchOpen ? searchMessages(searchPool, searchQuery) : []), [searchOpen, searchPool, searchQuery]);
  const openSearch = async () => {
    setSearchOpen(true);
    setSearchBusy(true);
    try {
      setSearchPool(await chat.buildSearchPool());
    } finally {
      setSearchBusy(false);
    }
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchPool([]);
  };
  const goToMessage = async (key: string) => {
    closeSearch();
    setPinsOpen(false);
    if (!(await chat.ensureLoaded(key))) return;
    stickRef.current = false;
    setTimeout(() => {
      const index = chat.snapshot().lines.findIndex(l => l.key === key);
      if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
      setFlashKey(key);
      setTimeout(() => setFlashKey(current => (current === key ? '' : current)), 1800);
    }, 80);
  };

  // ---- pengelolaan grup ----
  const run = async (action: () => Promise<GroupResult>, fallback: string, done = '') => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const res = await action();
      if (res.ok) {
        setInfo(done);
        await loadInfo().then(list => chat.setMembers(list));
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

  const addUser = (user: FoundUser) => void run(() => groups.addMember(groupId, user.id), 'Gagal menambah anggota', 'Anggota ditambahkan');

  const shareInvite = async () => {
    const res = await groups.createInvite(groupId, { expiresInSeconds: 86400, maxUses: 20 });
    if (res.ok && res.invite) await Share.share({ message: `${API_BASE_URL}/grup/gabung#${res.invite.token}` }).catch(() => undefined);
    else setError(explain(res, 'Gagal membuat link'));
  };

  const rename = async () => {
    if (await run(() => groups.rename(groupId, newName), 'Gagal mengganti nama', 'Nama diganti')) setNewName('');
  };

  const decide = async (userId: string, approve: boolean) => {
    if (approve) await run(() => groups.addMember(groupId, userId), 'Gagal menyetujui', 'Anggota disetujui');
    else {
      await groups.rejectJoin(groupId, userId);
      await loadInfo();
    }
  };

  const leave = async () => {
    if (await run(() => groups.leave(groupId), 'Gagal keluar dari grup')) onBack();
  };

  // tombol back: tutup panel/pencarian/pin yang terbuka dulu, baru kembali ke daftar chat
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (panel) setPanel(false);
      else if (searchOpen) setSearchOpen(false);
      else if (pinsOpen) setPinsOpen(false);
      else onBack();
      return true;
    });
    return () => sub.remove();
  }, [panel, searchOpen, pinsOpen, onBack]);

  const report = async (reason: string) => {
    const res = await rpc<{ ok: boolean }>('seru24_report_user', { p_target: reportTarget, p_reason: reason }).catch(() => ({ ok: false }));
    setInfo(res.ok ? 'Laporan terkirim' : '');
    setError(res.ok ? '' : 'Laporan gagal dikirim');
    if (res.ok) setReportTarget('');
  };

  const memberActions = (m: GroupMember) => {
    if (m.user_id === account.me?.id) return null;
    if (m.role === 'owner' || !isAdmin) return null;
    const role: GroupRole = m.role === 'admin' ? 'member' : 'admin';
    return (
      <View style={[ui.row, styles.wrap]}>
        {isOwner ? <Button label={m.role === 'admin' ? 'Cabut admin' : 'Jadikan admin'} variant="plain" busy={busy} onPress={() => void run(() => groups.setRole(groupId, m.user_id, role), 'Gagal mengubah peran', 'Peran diubah')} /> : null}
        {isOwner ? <Button label="Pindah pemilik" variant="plain" busy={busy} onPress={() => void run(() => groups.setRole(groupId, m.user_id, 'owner'), 'Gagal memindahkan pemilik', 'Kepemilikan dipindahkan')} /> : null}
        {isAdmin && (isOwner || m.role === 'member') ? <Button label="Keluarkan" variant="danger" busy={busy} onPress={() => void run(() => groups.removeMember(groupId, m.user_id), 'Gagal mengeluarkan anggota', 'Anggota dikeluarkan dan kunci diganti')} /> : null}
      </View>
    );
  };

  // ---- tampilan pesan ----
  const lines = snap.lines;
  const showDay = (index: number) => {
    const current = lines[index];
    const previous = lines[index - 1];
    return Boolean(current && !(previous && isSameDay(previous.createdAt, current.createdAt)));
  };
  const isTight = (index: number) => {
    const current = lines[index];
    const previous = lines[index - 1];
    return Boolean(current && previous && current.senderId === previous.senderId && isSameDay(previous.createdAt, current.createdAt));
  };
  const statusText = (l: GroupLine) => {
    // ✓✓ bila semua anggota yang mengizinkan tanda baca sudah membaca
    const status = bubbleStatus(l, snap.readSeq);
    if (l.pending && !l.file && l.progress) return l.progress; // teks yang menunggu sinyal (antrean offline)
    return l.pending || l.failed ? status.text : `${formatClock(l.createdAt)}${status.ticks ? ` ${status.ticks}` : ''}`;
  };

  return (
    <KeyboardAvoidingView style={[ui.screen, styles.screen]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View style={[ui.row, { justifyContent: 'space-between' }]}>
        <View style={[ui.row, styles.grow]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Kembali" onPress={onBack}>
            <Text style={styles.back}>←</Text>
          </Pressable>
          <View style={styles.grow}>
            <Text numberOfLines={1} style={styles.title}>{title}</Text>
            {presenceLine ? (
              <Text numberOfLines={1} style={[ui.muted, presenceState.typingIds.length ? { color: colors.accent, fontStyle: 'italic' } : null]}>{presenceLine}</Text>
            ) : null}
          </View>
        </View>
        <Button label={searchOpen ? 'Tutup' : 'Cari'} variant="plain" onPress={() => (searchOpen ? closeSearch() : void openSearch())} />
        <Button label={panel ? 'Tutup' : 'Info'} variant="plain" onPress={() => setPanel(v => !v)} />
      </View>

      {snap.pins.length ? (
        <View style={ui.card}>
          <Pressable accessibilityRole="button" onPress={() => setPinsOpen(v => !v)} style={ui.row}>
            <Text style={[styles.grow, { color: colors.text }]} numberOfLines={1}>📌 {replySnippet(snap.pins[0])}</Text>
            <Text style={ui.muted}>{snap.pins.length}/{MAX_PINS}</Text>
          </Pressable>
          {pinsOpen
            ? snap.pins.map(p => (
                <View key={p.key} style={ui.row}>
                  <Pressable style={styles.grow} onPress={() => void goToMessage(p.key)}>
                    <Text style={ui.muted}>{formatTime(p.createdAt)}</Text>
                    <Text style={{ color: colors.text }} numberOfLines={2}>{replySnippet(p)}</Text>
                  </Pressable>
                  <Button label="Lepas" variant="plain" onPress={() => void chat.togglePin(p.key)} />
                </View>
              ))
            : null}
        </View>
      ) : null}

      {searchOpen ? (
        <View style={ui.card}>
          <TextInput style={ui.input} value={searchQuery} onChangeText={setSearchQuery} placeholder="Cari di grup ini" placeholderTextColor={colors.muted} autoFocus accessibilityLabel="Cari pesan" />
          <Text style={ui.muted}>Pencarian hanya di HP ini; tidak memakai server.</Text>
          {searchBusy ? <Text style={ui.muted}>Menyiapkan pesan…</Text> : null}
          {!searchBusy && searchQuery.trim() && searchHits.length === 0 ? <Text style={ui.muted}>Tidak ada pesan yang cocok.</Text> : null}
          {searchHits.slice(0, 20).map(hit => (
            <Pressable key={hit.key} onPress={() => void goToMessage(hit.key)} style={styles.hit}>
              <Text style={ui.muted}>{formatTime(hit.createdAt)}</Text>
              <Text style={{ color: colors.text }} numberOfLines={2}>
                {hit.before}
                <Text style={styles.mark}>{hit.match}</Text>
                {hit.after}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {panel && group ? (
        <View style={[ui.card, styles.panel]}>
          <FlatList
            data={members}
            keyExtractor={m => m.user_id}
            ListHeaderComponent={
              <View style={styles.gap}>
                {group.rotation_needed && isAdmin ? <Text style={ui.notice}>Ada anggota yang keluar. Ganti kunci grup agar ia tidak bisa membaca pesan baru.</Text> : null}
                <Text style={styles.strong}>{group.member_count} anggota</Text>
              </View>
            }
            renderItem={({ item }) => (
              <View style={styles.member}>
                <View style={[ui.row, styles.memberLine]}>
                  <Text style={[{ color: colors.text }, styles.memberName]}>
                    {item.display_name || `@${item.username}`} <Text style={ui.muted}>@{item.username} · {item.role}</Text>
                  </Text>
                  {item.user_id !== account.me?.id ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Laporkan ${item.display_name || item.username}`}
                      onPress={() => setReportTarget(reportTarget === item.user_id ? '' : item.user_id)}
                      hitSlop={8}
                      style={[styles.reportIcon, reportTarget === item.user_id ? styles.reportIconOn : null]}>
                      <Text style={[styles.reportMark, reportTarget === item.user_id ? { color: colors.accent } : null]}>!</Text>
                    </Pressable>
                  ) : null}
                </View>
                {memberActions(item)}
                {reportTarget === item.user_id ? (
                  <View style={[ui.row, styles.wrap]}>
                    {REPORT_REASONS.map(r => (
                      <Button key={r.value} label={r.label} variant="plain" onPress={() => void report(r.value)} />
                    ))}
                  </View>
                ) : null}
              </View>
            )}
            ListFooterComponent={
              <View style={styles.gap}>
                {isAdmin ? (
                  <>
                    <UserSuggest placeholder="Tambah anggota: ketik username atau nama" actionLabel="Tambah" exclude={members.map(m => m.user_id)} busy={busy} onPick={addUser} />
                    <View style={ui.row}>
                      <TextInput style={[ui.input, styles.grow]} value={newName} onChangeText={setNewName} placeholder="Ganti nama grup" placeholderTextColor={colors.muted} maxLength={100} />
                      <Button label="Ganti" variant="plain" busy={busy} disabled={!newName.trim()} onPress={rename} />
                    </View>
                    <View style={[ui.row, styles.wrap]}>
                      <Button label="Bagikan link undangan" variant="plain" busy={busy} onPress={() => void shareInvite()} />
                      <Button label="Ganti kunci grup" variant="plain" busy={busy} onPress={() => void run(() => groups.rotateKey(groupId), 'Gagal merotasi kunci', 'Kunci grup diganti')} />
                    </View>
                    {requests.length ? <Text style={styles.strong}>Permintaan bergabung</Text> : null}
                    {requests.map(r => (
                      <View key={r.user_id} style={ui.row}>
                        <Text style={[styles.grow, { color: colors.text }]} numberOfLines={1}>{r.display_name || `@${r.username}`}</Text>
                        <Button label="Setujui" busy={busy} onPress={() => void decide(r.user_id, true)} />
                        <Button label="Tolak" variant="plain" busy={busy} onPress={() => void decide(r.user_id, false)} />
                      </View>
                    ))}
                  </>
                ) : null}
                <Button label="Hapus riwayat grup di HP ini" variant="danger" onPress={confirmClear} />
                <Button label="Keluar dari grup" variant="danger" busy={busy} onPress={() => void leave()} />
              </View>
            }
          />
        </View>
      ) : null}

      {changedKeys.map(userId => {
        const member = members.find(m => m.user_id === userId);
        return (
          <View key={userId} style={[ui.row, styles.replying]}>
            <Text style={[ui.notice, styles.grow]}>
              Kunci keamanan {member ? member.display_name || `@${member.username}` : 'seorang anggota'} berubah. Pastikan lewat jalur lain sebelum mempercayainya.
            </Text>
            <Button label="Percayai" variant="plain" busy={busy} onPress={() => void run(async () => {
              await groups.trustMemberKey(userId);
              setChangedKeys(await groups.changedMemberKeys(groupId));
              return { ok: true };
            }, 'Gagal mempercayai kunci', 'Kunci dipercayai')} />
          </View>
        );
      })}

      <FlatList
        ref={listRef}
        style={styles.grow}
        data={lines}
        keyExtractor={l => l.key}
        extraData={`${flashKey}|${JSON.stringify(downloads)}`}
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        // tinggi gelembung (file, gambar, teks panjang) baru terukur setelah dirender dan pesan sinkronisasi datang belakangan:
        // selama pembaca di bawah, ikuti ukuran isi supaya selalu mendarat di pesan terakhir, seperti ChatScreen
        onContentSizeChange={(_width, height) => {
          contentHeightRef.current = height;
          if (stickRef.current) jumpToEnd();
        }}
        onLayout={e => {
          listHeightRef.current = e.nativeEvent.layout.height;
        }}
        onScroll={e => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          // gulir otomatis (dan isi yang bertambah tinggi karena gambar selesai dimuat) bukan tanda pembaca meninggalkan bawah;
          // event gulir bisa tiba terlambat, jadi sesaat setelah gulir otomatis penanda tidak dihitung ulang
          if (Date.now() >= autoScrollUntilRef.current) {
            stickRef.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 160;
          }
          if (contentOffset.y < TOP_LOAD_PX && snap.hasOlder && !snap.loadingOlder) void chat.loadOlder();
        }}
        scrollEventThrottle={100}
        onScrollToIndexFailed={() => undefined}
        ListHeaderComponent={
          snap.loadingOlder ? (
            <ActivityIndicator style={styles.older} color={colors.accent} />
          ) : snap.hasOlder ? (
            <Pressable accessibilityRole="button" onPress={() => void chat.loadOlder()} style={styles.older}>
              <Text style={ui.link}>Muat pesan lama</Text>
            </Pressable>
          ) : undefined
        }
        ListEmptyComponent={snap.ready ? <Text style={[ui.muted, styles.empty]}>Belum ada pesan.</Text> : undefined}
        renderItem={({ item, index }) => {
          const quote = item.replyTo && !item.deleted ? chat.quote(item) : null;
          return (
            <View>
              {showDay(index) ? <Text style={styles.day}>{formatDayLabel(item.createdAt)}</Text> : null}
              <Pressable
                onLongPress={() => showActions(item)}
                style={[styles.bubble, item.mine ? styles.mine : null, item.failed ? styles.failed : null, isTight(index) ? styles.tight : null, flashKey === item.key ? styles.flash : null]}>
                {!item.mine && !isTight(index) ? <Text style={styles.who}>{item.sender}</Text> : null}
                {quote ? (
                  <View style={styles.quote}>
                    {quote.who ? <Text style={styles.quoteWho}>{quote.who}</Text> : null}
                    <Text style={ui.muted} numberOfLines={2}>{quote.snippet}</Text>
                  </View>
                ) : null}
                {item.deleted ? <Text style={ui.muted}>Pesan dihapus</Text> : item.file && isVoiceFile(item.file) ? (
                  <VoiceBubble file={item.file} voice={voice} pending={item.pending} onToggle={() => void toggleVoice(item)} />
                ) : item.file ? (
                  <View style={{ gap: 6 }}>
                    {isPreviewableImage(item.file) ? <ImagePreview file={item.file} /> : null}
                  <FileCard
                    file={item.file}
                    progress={item.progress || downloads[item.key]?.progress}
                    fraction={downloads[item.key]?.fraction}
                    saved={Boolean(downloads[item.key]?.savedUri)}
                    pending={item.pending}
                    onPress={() => void openOrDownload(item)}
                  />
                  </View>
                ) : item.text === null ? <Text style={ui.muted}>Pesan tidak dapat dibuka</Text> : <Text style={{ color: colors.text }}>{item.text}</Text>}
                <Text style={[styles.time, item.failed ? { color: colors.danger } : null]}>
                  {snap.pinKeys.includes(item.key) ? '📌 ' : ''}
                  {statusText(item)}
                </Text>
              </Pressable>
            </View>
          );
        }}
      />

      {info ? <Text style={ui.muted}>{info}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {replyingTo ? (
        <View style={[ui.row, styles.replying]}>
          <View style={styles.grow}>
            <Text style={styles.quoteWho}>Membalas {replyingTo.mine ? 'diri sendiri' : replyingTo.sender}</Text>
            <Text style={ui.muted} numberOfLines={1}>{replySnippet(replyingTo)}</Text>
          </View>
          <Button label="Batal" variant="plain" onPress={() => setReplyingTo(null)} />
        </View>
      ) : null}
      {snap.scheduled.map(item => (
        <View key={item.row.id} style={[ui.row, styles.replying]}>
          <Text style={{ color: item.row.status === 'failed' ? colors.danger : colors.accent, fontWeight: '600' }}>
            {item.row.status === 'failed' ? 'Gagal' : formatScheduleTime(item.row.send_at, new Date())}
          </Text>
          <Text style={[ui.muted, styles.grow]} numberOfLines={1}>
            {item.row.status === 'failed' ? scheduledFailureText(item.row) : (item.text ?? 'Pesan terjadwal')}
          </Text>
          <Button label="✕" variant="plain" onPress={() => cancelScheduled(item.row.id)} />
        </View>
      ))}
      <PopupMenu open={actionsFor !== null} onClose={() => setActionsFor(null)}>
        <MenuItem
          label="Balas"
          onPress={() => {
            const target = actionsFor;
            setActionsFor(null);
            if (target) setReplyingTo(target);
          }}
        />
        {actionsFor && (actionsFor.file || actionsFor.text) ? (
          <MenuItem
            label="Teruskan"
            onPress={() => {
              const target = actionsFor;
              setActionsFor(null);
              if (target) setForwardPayload(target.file ? { file: target.file } : target.text ? { text: target.text } : null);
            }}
          />
        ) : null}
        <MenuItem
          label={actionsFor && snap.pinKeys.includes(actionsFor.key) ? 'Lepas pin' : snap.pinFull ? 'Sematkan (penuh)' : 'Sematkan'}
          disabled={!actionsFor || (!snap.pinKeys.includes(actionsFor.key) && snap.pinFull)}
          onPress={() => {
            const target = actionsFor;
            setActionsFor(null);
            if (target) void chat.togglePin(target.key);
          }}
        />
        {actionsFor?.mine ? (
          <MenuItem
            label="Hapus pesan"
            danger
            onPress={() => {
              const target = actionsFor;
              setActionsFor(null);
              if (target) confirmRemove(target);
            }}
          />
        ) : null}
      </PopupMenu>
      <ForwardSheet payload={forwardPayload} onClose={() => setForwardPayload(null)} />
      <AttachMenu
        open={attachOpen}
        onClose={() => {
          setAttachOpen(false);
          setAttachForSchedule(false);
        }}
        onPick={kind => void attachFiles(kind)}
      />
      <ScheduleSheet
        open={scheduleOpen}
        busy={scheduleBusy}
        error={scheduleError}
        subject={scheduleFile.attachment?.label}
        progress={scheduleFile.progress}
        onClose={closeSchedule}
        onPick={at => void confirmSchedule(at)}
        onInvalid={setScheduleError}
      />
      {!online && !recorder.recording ? <Text style={ui.muted}>Lampiran dan pesan suara butuh jaringan; teks tetap terkirim otomatis saat online.</Text> : null}
      {recorder.recording ? (
        <RecordingBar
          seconds={recorder.seconds}
          onCancel={recorder.cancel}
          onSend={() => void recorder.finish()}
          onSchedule={() => {
            recorder.stop().then(file => file && openSchedule({ file, label: '🎤 Pesan suara' })).catch(() => undefined);
          }}
        />
      ) : (
      <View style={ui.row}>
        <Button label="📎" variant="plain" disabled={!online} onPress={() => setAttachOpen(true)} />
        <TextInput
          style={[ui.input, styles.grow]}
          value={draft}
          onChangeText={onDraftChange}
          placeholder="Tulis pesan"
          placeholderTextColor={colors.muted}
          maxLength={MAX_TEXT_LENGTH}
          multiline
          accessibilityLabel="Pesan"
        />
        <Button
          label="⏰"
          variant="plain"
          disabled={!draft.trim() && !online}
          onPress={() => {
            if (draft.trim()) {
              openSchedule();
              return;
            }
            // kotak tulis kosong: pilih dokumen / foto untuk dijadwalkan
            setAttachForSchedule(true);
            setAttachOpen(true);
          }}
        />
        {!draft.trim() && recorder.available ? (
          <Button label="🎤" disabled={!online} onPress={() => void recorder.start()} />
        ) : (
          <Button label="Kirim" onPress={() => void send()} disabled={!draft.trim()} />
        )}
      </View>
      )}
    </KeyboardAvoidingView>
  );
};

const styles = themed(() => ({
  screen: { padding: 16, gap: 10 },
  grow: { flex: 1 },
  wrap: { flexWrap: 'wrap' },
  gap: { gap: 8, paddingVertical: 8 },
  panel: { maxHeight: '55%' },
  back: { fontSize: 24, color: colors.text },
  title: { fontSize: 20, fontWeight: '700', color: colors.text, letterSpacing: -0.4 },
  strong: { color: colors.text, fontWeight: '600' },
  member: { gap: 6, paddingVertical: 6 },
  memberLine: { alignItems: 'center', gap: 8 },
  memberName: { flex: 1 },
  reportIcon: { width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  reportIconOn: { borderColor: colors.accent },
  reportMark: { color: colors.muted, fontSize: 15, fontWeight: '700', lineHeight: 18 },
  hit: { paddingVertical: 6, gap: 2 },
  mark: { backgroundColor: `${colors.accent}44`, color: colors.text },
  older: { alignSelf: 'center', paddingVertical: 10 },
  empty: { textAlign: 'center', paddingVertical: 24 },
  day: { alignSelf: 'center', marginVertical: 8, fontSize: 12, color: colors.muted },
  bubble: {
    alignSelf: 'flex-start',
    maxWidth: '82%',
    gap: 3,
    marginVertical: 3,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: `${colors.accent}22` },
  failed: { borderColor: colors.danger },
  tight: { marginTop: -2 },
  flash: { borderColor: colors.accent, borderWidth: 2 },
  who: { fontSize: 12, fontWeight: '700', color: colors.accent },
  quote: { gap: 1, paddingLeft: 8, borderLeftWidth: 3, borderLeftColor: colors.accent },
  quoteWho: { fontSize: 12, fontWeight: '700', color: colors.accent },
  time: { fontSize: 11, color: colors.muted, alignSelf: 'flex-end' },
  replying: { padding: 8, borderRadius: 12, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
}));
