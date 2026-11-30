import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { FoundUser } from '../../../web/shared/chat-core';
import { groups, rpc } from '../lib/core';
import { Button } from '../components/Button';
import { colors, ui } from '../theme';

interface Props {
  onBack: () => void;
  onOpenGroup: (groupId: string) => void;
  /** Link undangan dari deep link; langsung terisi di kolom tempel. */
  initialInvite?: string;
}

const CREATE_ERRORS: Record<string, string> = {
  unavailable: 'Salah satu anggota tidak bisa ditambahkan (diblokir atau tidak aktif)',
  rate_limited: 'Terlalu sering membuat grup, coba lagi nanti',
  stale_key: 'Kunci salah satu anggota berubah, coba lagi',
};

const JOIN_ERRORS: Record<string, string> = {
  invalid_invite: 'Link undangan tidak valid, kedaluwarsa, atau sudah dicabut',
  rejected: 'Permintaan bergabung ditolak admin grup',
  group_full: 'Grup sudah penuh',
  rate_limited: 'Terlalu banyak percobaan, coba lagi nanti',
};

/** Token ada di fragment link (#token); tempelan token polos juga diterima. */
const tokenFrom = (input: string) => {
  const text = input.trim();
  const hash = text.indexOf('#');
  return hash >= 0 ? text.slice(hash + 1) : text;
};

export const NewGroupScreen = ({ onBack, onOpenGroup, initialInvite }: Props) => {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [members, setMembers] = useState<FoundUser[]>([]);
  const [link, setLink] = useState(initialInvite ?? '');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  const addMember = async () => {
    setError('');
    const username = query.trim().toLowerCase().replace(/^@/, '');
    if (!username) return;
    setBusy(true);
    try {
      const [user] = await rpc<FoundUser[]>('seru24_search_user', { p_username: username });
      if (!user) setError('Pengguna tidak ditemukan');
      else setMembers(prev => (prev.some(m => m.id === user.id) ? prev : [...prev, user]));
      setQuery('');
    } catch {
      setError('Pencarian gagal');
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await groups.createGroup(name, members.map(m => m.id));
      if (res.ok && res.conversation_id) onOpenGroup(res.conversation_id);
      else setError(CREATE_ERRORS[res.code ?? ''] ?? 'Gagal membuat grup');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal membuat grup');
    } finally {
      setBusy(false);
    }
  };

  const join = async () => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const res = await groups.joinViaInvite(tokenFrom(link));
      if (res.ok) {
        setInfo('Permintaan terkirim. Anda masuk setelah admin grup menyetujui.');
        setLink('');
      } else if (res.code === 'already_member') setInfo('Anda sudah menjadi anggota grup ini.');
      else setError(JOIN_ERRORS[res.code ?? ''] ?? 'Gagal bergabung');
    } catch {
      setError('Gagal bergabung');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[ui.screen, { padding: 16, gap: 12 }]}>
      <View style={ui.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="Kembali" onPress={onBack}>
          <Text style={{ fontSize: 24, color: colors.text }}>←</Text>
        </Pressable>
        <Text style={ui.title}>Grup baru</Text>
      </View>

      <TextInput
        style={ui.input}
        value={name}
        onChangeText={setName}
        placeholder="Nama grup"
        placeholderTextColor={colors.muted}
        maxLength={100}
        accessibilityLabel="Nama grup"
      />
      <View style={ui.row}>
        <TextInput
          style={[ui.input, { flex: 1 }]}
          value={query}
          onChangeText={setQuery}
          placeholder="Tambah anggota lewat username persis"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={31}
          onSubmitEditing={addMember}
          accessibilityLabel="Username anggota"
        />
        <Button label="Tambah" onPress={addMember} variant="plain" busy={busy} />
      </View>

      {members.map(m => (
        <View key={m.id} style={[ui.card, ui.row, { justifyContent: 'space-between', padding: 10 }]}>
          <Text style={{ color: colors.text, flex: 1 }} numberOfLines={1}>
            {m.display_name || `@${m.username}`} <Text style={ui.muted}>@{m.username}</Text>
          </Text>
          <Button label="Hapus" variant="plain" onPress={() => setMembers(prev => prev.filter(x => x.id !== m.id))} />
        </View>
      ))}
      {members.length === 0 ? <Text style={ui.muted}>Belum ada anggota. Tambahkan minimal satu orang.</Text> : null}

      <Button label="Buat grup" onPress={create} busy={busy} disabled={!name.trim() || members.length === 0} />
      <Text style={ui.muted}>Isi pesan dan nama grup dienkripsi end-to-end; server tidak bisa membacanya.</Text>

      <View style={[ui.card, { marginTop: 8 }]}>
        <Text style={{ color: colors.text, fontWeight: '600' }}>Punya link undangan?</Text>
        <TextInput
          style={ui.input}
          value={link}
          onChangeText={setLink}
          placeholder="Tempel link undangan"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Link undangan"
        />
        <Button label="Minta bergabung" variant="plain" onPress={join} busy={busy} disabled={!link.trim()} />
      </View>

      {info ? <Text style={ui.muted}>{info}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
};
