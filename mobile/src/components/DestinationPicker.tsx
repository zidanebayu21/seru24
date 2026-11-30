import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { MAX_FORWARD_TARGETS, filterDestinations, type Destination } from '../../../web/shared/forward-core';
import { listDestinations } from '../lib/forward';
import { colors, themed, ui } from '../theme';

interface Props {
  /** true = boleh pilih beberapa (maks MAX_FORWARD_TARGETS) lalu konfirmasi; false = satu ketukan langsung memilih. */
  multi: boolean;
  disabled?: boolean;
  /** Dipanggil saat tujuan dipilih (mode satu) atau tombol kirim ditekan (mode banyak). */
  onChoose: (destinations: Destination[]) => void;
  /** Teks tombol konfirmasi pada mode banyak, mis. "Kirim". */
  confirmLabel?: string;
}

/** Daftar chat dan grup sebagai tujuan, dengan pencarian nama. */
export const DestinationPicker = ({ multi, disabled, onChoose, confirmLabel = 'Kirim' }: Props) => {
  const [all, setAll] = useState<Destination[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    listDestinations()
      .then(list => {
        if (!cancelled) setAll(list);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => filterDestinations(all, query), [all, query]);

  const toggle = (id: string) =>
    setSelected(current =>
      current.includes(id) ? current.filter(x => x !== id) : current.length < MAX_FORWARD_TARGETS ? [...current, id] : current,
    );

  const confirm = () => onChoose(all.filter(d => selected.includes(d.conversationId)));

  return (
    <View style={{ gap: 8, flex: 1 }}>
      <TextInput
        style={[ui.input, { borderRadius: 24, paddingHorizontal: 18 }]}
        value={query}
        onChangeText={setQuery}
        placeholder="Cari chat atau grup"
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel="Cari tujuan"
      />
      {loading ? (
        <ActivityIndicator color={colors.accent} />
      ) : failed ? (
        <Text style={ui.error}>Daftar tujuan gagal dimuat.</Text>
      ) : visible.length === 0 ? (
        <Text style={ui.muted}>Tidak ada tujuan yang cocok.</Text>
      ) : (
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
          {visible.map(d => {
            const on = selected.includes(d.conversationId);
            return (
              <Pressable
                key={d.conversationId}
                accessibilityRole={multi ? 'checkbox' : 'button'}
                accessibilityState={multi ? { checked: on } : undefined}
                disabled={disabled}
                onPress={() => (multi ? toggle(d.conversationId) : onChoose([d]))}
                style={[styles.row, on ? styles.rowOn : null]}>
                <Text style={[styles.mark, on ? { color: colors.accent } : null]}>{multi ? (on ? '☑' : '☐') : d.kind === 'group' ? '👥' : '💬'}</Text>
                <Text numberOfLines={1} style={styles.label}>{d.label}</Text>
                <Text style={ui.muted}>{d.kind === 'group' ? 'Grup' : 'Chat'}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      {multi ? (
        <View style={{ gap: 6 }}>
          <Text style={[ui.muted, { fontSize: 12 }]}>Pilih sampai {MAX_FORWARD_TARGETS} tujuan. Tetap terenkripsi dengan kunci tiap tujuan.</Text>
          <Pressable
            accessibilityRole="button"
            disabled={disabled || selected.length === 0}
            onPress={confirm}
            style={[styles.confirm, { opacity: disabled || selected.length === 0 ? 0.4 : 1 }]}>
            <Text style={{ color: colors.accentText, fontWeight: '700' }}>{confirmLabel}{selected.length ? ` (${selected.length})` : ''}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
};

const styles = themed(() => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 10 },
  rowOn: { backgroundColor: `${colors.accent}18` },
  mark: { fontSize: 18, width: 26, textAlign: 'center', color: colors.muted },
  label: { flex: 1, color: colors.text, fontSize: 16 },
  confirm: { backgroundColor: colors.accent, borderRadius: 12, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
}));
