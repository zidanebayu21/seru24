import React from 'react';
import { Text, View } from 'react-native';
import type { Destination } from '../../../web/shared/forward-core';
import { Button } from '../components/Button';
import { DestinationPicker } from '../components/DestinationPicker';
import type { PendingShare } from '../lib/share';
import { ui } from '../theme';

interface Props {
  share: PendingShare;
  onChoose: (destination: Destination) => void;
  onCancel: () => void;
}

const summaryOf = (share: PendingShare) => {
  const parts: string[] = [];
  if (share.text) parts.push(share.text.length > 140 ? `${share.text.slice(0, 140)}…` : share.text);
  if (share.files.length === 1) parts.push(`📎 ${share.files[0]!.name}`);
  else if (share.files.length > 1) parts.push(`📎 ${share.files.length} file`);
  if (share.skipped > 0) parts.push(`${share.skipped} file dilewati (terlalu besar atau tidak terbaca)`);
  return parts.join('\n');
};

/** "Bagikan ke seru24" dari aplikasi lain: pilih chat atau grup tujuan, lalu isinya dikirim dari layar tujuan. */
export const ShareScreen = ({ share, onChoose, onCancel }: Props) => (
  <View style={[ui.screen, { padding: 16, gap: 12 }]}>
    <View style={ui.row}>
      <Text style={[ui.title, { flex: 1 }]}>Kirim ke…</Text>
      <Button label="Batal" variant="plain" onPress={onCancel} />
    </View>
    <Text style={ui.muted} numberOfLines={5}>{summaryOf(share)}</Text>
    <DestinationPicker multi={false} onChoose={([destination]) => destination && onChoose(destination)} />
  </View>
);
