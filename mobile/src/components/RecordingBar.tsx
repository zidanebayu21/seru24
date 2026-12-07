import React from 'react';
import { Text, View } from 'react-native';
import { formatClockSeconds } from '../../../web/shared/file-core';
import { Button } from './Button';
import { colors, themed, ui } from '../theme';

interface Props {
  seconds: number;
  onCancel: () => void;
  onSend: () => void;
  /** Hentikan rekaman lalu pilih waktu kirim. */
  onSchedule?: () => void;
}

/** Bilah saat merekam pesan suara: batalkan, titik merah + waktu berjalan, dan kirim. */
export const RecordingBar = ({ seconds, onCancel, onSend, onSchedule }: Props) => (
  <View style={[ui.row, styles.bar]} accessibilityLabel="Merekam pesan suara" accessibilityLiveRegion="polite">
    <Button label="✕" variant="plain" onPress={onCancel} />
    <View style={styles.dot} />
    <Text style={styles.time}>{formatClockSeconds(seconds)}</Text>
    <Text style={[ui.muted, { flex: 1 }]}>Merekam…</Text>
    {onSchedule ? <Button label="⏰" variant="plain" onPress={onSchedule} /> : null}
    <Button label="Kirim" onPress={onSend} />
  </View>
);

const styles = themed(() => ({
  bar: { alignItems: 'center', gap: 10 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  time: { color: colors.text, fontWeight: '700', fontVariant: ['tabular-nums'] },
}));
