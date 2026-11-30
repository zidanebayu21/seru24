import React, { useEffect, useState } from 'react';
import { Modal, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { forwardToAll, type Destination, type ForwardOutcome, type ForwardPayload } from '../../../web/shared/forward-core';
import { forwarder } from '../lib/forward';
import { Button } from './Button';
import { DestinationPicker } from './DestinationPicker';
import { colors, themed, ui } from '../theme';

interface Props {
  /** Isi yang diteruskan; null = sheet tertutup. */
  payload: ForwardPayload | null;
  onClose: () => void;
}

/** Teruskan satu pesan (teks atau file) ke satu atau beberapa chat/grup, lalu tampilkan hasil per tujuan. */
export const ForwardSheet = ({ payload, onClose }: Props) => {
  // Modal tidak ikut SafeAreaView: jarak dari status bar dan bilah gestur dihitung sendiri
  const insets = useSafeAreaInsets();
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');
  const [outcomes, setOutcomes] = useState<ForwardOutcome[]>([]);

  useEffect(() => {
    if (payload) {
      setSending(false);
      setStatus('');
      setOutcomes([]);
    }
  }, [payload]);

  const send = async (destinations: Destination[]) => {
    if (!payload || sending) return;
    setSending(true);
    setOutcomes(await forwardToAll(forwarder, destinations, payload, setStatus));
    setStatus('');
    setSending(false);
  };

  const preview = !payload ? '' : 'text' in payload ? payload.text.slice(0, 140) : `📎 ${payload.file.name}`;

  return (
    <Modal visible={Boolean(payload)} animationType="slide" onRequestClose={() => (sending ? undefined : onClose())}>
      <View style={[ui.screen, styles.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}>
        <View style={ui.row}>
          <Text style={[ui.title, { flex: 1 }]}>Teruskan pesan</Text>
          <Button label="Tutup" variant="plain" disabled={sending} onPress={onClose} />
        </View>
        <Text style={ui.muted} numberOfLines={2}>{preview}</Text>
        {outcomes.length ? (
          <View style={{ gap: 8 }}>
            {outcomes.map(o => (
              <View key={o.destination.conversationId} style={[ui.row, { justifyContent: 'space-between' }]}>
                <Text style={{ color: colors.text, flex: 1 }} numberOfLines={1}>{o.destination.label}</Text>
                <Text style={{ color: o.ok ? colors.accent : colors.danger }}>{o.ok ? '✓ Terkirim' : `✕ ${o.message}`}</Text>
              </View>
            ))}
            <Button label="Selesai" onPress={onClose} />
          </View>
        ) : (
          <>
            {status ? <Text style={ui.muted}>{status}</Text> : null}
            <DestinationPicker multi disabled={sending} onChoose={destinations => void send(destinations)} />
          </>
        )}
      </View>
    </Modal>
  );
};

const styles = themed(() => ({
  body: { padding: 16, gap: 12 },
}));

