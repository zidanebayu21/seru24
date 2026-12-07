import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { deviceTitle, formatLastSeen, type DeviceRow } from '../../../web/shared/device-core';
import { errorMessage } from '../../../web/shared/secure-fetch-core';
import { Button } from '../components/Button';
import { account } from '../lib/core';
import { devices } from '../lib/devices';
import { colors, themed, ui } from '../theme';

interface Props {
  onBack: () => void;
}

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : errorMessage(error, fallback);

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

/** Perangkat yang sedang masuk ke akun; perangkat lain bisa dikeluarkan (OWASP ASVS V3.3.4). */
export const DevicesScreen = ({ onBack }: Props) => {
  const [list, setList] = useState<DeviceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      setList(await devices.list());
    } catch (e) {
      setError(messageOf(e, 'Gagal memuat daftar perangkat.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (id: string, action: () => Promise<string>) => {
    setBusyId(id);
    setError('');
    setNotice('');
    try {
      setNotice(await action());
      await load();
    } catch (e) {
      setError(messageOf(e, 'Gagal mencabut perangkat.'));
    } finally {
      setBusyId('');
    }
  };

  const revoke = (device: DeviceRow) =>
    Alert.alert('Keluarkan perangkat?', `${deviceTitle(device)} harus login ulang dengan password.`, [
      { text: 'Batal', style: 'cancel' },
      {
        text: 'Keluarkan',
        style: 'destructive',
        onPress: () =>
          void run(device.id, async () => {
            await devices.revoke(device.id);
            return `${deviceTitle(device)} sudah dikeluarkan.`;
          }),
      },
    ]);

  const revokeOthers = () =>
    Alert.alert('Keluar dari semua perangkat lain?', 'Perangkat ini tetap masuk.', [
      { text: 'Batal', style: 'cancel' },
      {
        text: 'Keluarkan semua',
        style: 'destructive',
        onPress: () => void run('others', async () => `${await devices.revokeOthers()} perangkat lain sudah dikeluarkan.`),
      },
    ]);

  const hasOthers = list.some(device => !device.current);

  return (
    <ScrollView style={ui.screen} contentContainerStyle={{ padding: 16, gap: 12 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Kembali" onPress={onBack} hitSlop={8}>
        <Text style={{ color: colors.accent, fontSize: 18 }}>‹ Kembali</Text>
      </Pressable>
      <Text style={ui.title}>Perangkat saya</Text>
      <Text style={ui.muted}>
        @{account.me?.username} · Keluarkan perangkat yang tidak kamu kenali, lalu ganti password.
      </Text>
      {loading ? <Text style={ui.muted}>Memuat…</Text> : null}
      {list.map(device => (
        <View key={device.id} style={[styles.row, device.current && styles.current]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.name} numberOfLines={1}>{deviceTitle(device)}</Text>
            <Text style={ui.muted}>
              {device.current ? 'Perangkat ini' : formatLastSeen(device.last_seen_at, new Date())} · masuk sejak{' '}
              {formatDate(device.first_seen_at)}
            </Text>
          </View>
          {device.current ? null : (
            <Button label="Keluarkan" variant="danger" busy={busyId === device.id} disabled={Boolean(busyId)} onPress={() => revoke(device)} />
          )}
        </View>
      ))}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {hasOthers ? (
        <Button
          label="Keluar dari semua perangkat lain"
          variant="danger"
          busy={busyId === 'others'}
          disabled={Boolean(busyId)}
          onPress={revokeOthers}
        />
      ) : null}
    </ScrollView>
  );
};

const styles = themed(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  current: { borderColor: colors.accent },
  name: { color: colors.text, fontWeight: '600' },
}));
