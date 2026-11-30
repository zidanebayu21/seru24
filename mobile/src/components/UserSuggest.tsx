import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import type { FoundUser } from '../../../web/shared/chat-core';
import { SUGGEST_DEBOUNCE_MS, SUGGEST_LIMIT, createUserSuggest, withoutIds } from '../../../web/shared/user-search-core';
import { rpc } from '../lib/core';
import { Button } from './Button';
import { colors, themed, ui } from '../theme';

interface Props {
  placeholder: string;
  /** Teks tombol di tiap baris, mis. "Chat" atau "Tambah". */
  actionLabel: string;
  /** Pengguna yang disembunyikan (sudah dipilih / sudah jadi anggota). */
  exclude?: string[];
  busy?: boolean;
  onPick: (user: FoundUser) => void;
}

/**
 * Cari pengguna dengan saran yang mendekati (username atau nama), maksimal 50; kolom kosong menampilkan semua.
 * Pemakai hanya menerima pengguna yang dipilih lewat onPick.
 */
export const UserSuggest = ({ placeholder, actionLabel, exclude, busy, onPick }: Props) => {
  const suggest = useMemo(() => createUserSuggest(rpc), []);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FoundUser[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async (text: string) => {
    setLoading(true);
    setFailed(false);
    try {
      const rows = await suggest.search(text);
      if (rows) setResults(rows);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      suggest.cancel();
    },
    [suggest],
  );

  const onChange = (text: string) => {
    setQuery(text);
    setOpen(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(text), SUGGEST_DEBOUNCE_MS);
  };

  const close = () => {
    setOpen(false);
    suggest.cancel();
  };

  const visible = withoutIds(results, exclude ?? []);

  return (
    <View style={{ gap: 6 }}>
      <TextInput
        style={[ui.input, { borderRadius: 24, paddingHorizontal: 18 }]}
        value={query}
        onChangeText={onChange}
        onFocus={() => {
          setOpen(true);
          void load(query);
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={31}
        accessibilityLabel={placeholder}
      />
      {open ? (
        <View style={styles.panel}>
          {failed ? (
            <Text style={ui.error}>Pencarian gagal. Coba lagi.</Text>
          ) : loading && !results.length ? (
            <Text style={ui.muted}>Mencari…</Text>
          ) : !visible.length ? (
            <Text style={ui.muted}>Tidak ada pengguna yang cocok.</Text>
          ) : (
            <ScrollView style={styles.list} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {visible.map(user => (
                <View key={user.id} style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={{ fontWeight: '700', color: colors.text }}>{user.display_name || `@${user.username}`}</Text>
                    <Text numberOfLines={1} style={ui.muted}>@{user.username}</Text>
                  </View>
                  <Button label={actionLabel} onPress={() => onPick(user)} busy={busy} />
                </View>
              ))}
            </ScrollView>
          )}
          {results.length >= SUGGEST_LIMIT ? <Text style={ui.muted}>Menampilkan {SUGGEST_LIMIT} pengguna pertama. Ketik untuk mempersempit.</Text> : null}
          <Button label="Tutup" variant="plain" onPress={close} />
        </View>
      ) : null}
    </View>
  );
};

const styles = themed(() => ({
  panel: { gap: 6, padding: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 14, backgroundColor: colors.surface },
  list: { maxHeight: 280 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
}));
