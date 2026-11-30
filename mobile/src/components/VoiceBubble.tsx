import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatClockSeconds, voiceSecondsFromName, type FileMessageBody } from '../../../web/shared/file-core';
import type { VoiceState } from '../lib/audio';
import { colors, themed, ui } from '../theme';

interface Props {
  file: FileMessageBody;
  /** Status pemutar bersama (satu pesan suara bermain pada satu waktu); berlaku bila id-nya sama dengan file ini. */
  voice: VoiceState | null;
  pending?: boolean;
  onToggle: () => void;
}

/** Pemutar pesan suara di gelembung: tombol putar/jeda, bar progres, dan waktu. */
export const VoiceBubble = ({ file, voice, pending, onToggle }: Props) => {
  const mine = voice?.id === file.id ? voice : null;
  const playing = mine?.state === 'playing';
  const progress = mine && mine.durationMs > 0 ? Math.min(100, (mine.positionMs / mine.durationMs) * 100) : 0;
  const shown = mine && (mine.state === 'playing' || mine.state === 'paused') ? mine.positionMs / 1000 : (voiceSecondsFromName(file.name) ?? 0);
  return (
    <View style={styles.row}>
      <Pressable
        onPress={onToggle}
        disabled={pending}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Jeda' : 'Putar pesan suara'}
        style={[styles.button, { opacity: pending ? 0.5 : 1 }]}>
        <Text style={styles.glyph}>{playing ? '❚❚' : '▶'}</Text>
      </Pressable>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${progress}%` }]} />
      </View>
      <Text style={[ui.muted, { fontSize: 12 }]}>{mine?.state === 'loading' ? 'Memuat…' : formatClockSeconds(shown)}</Text>
    </View>
  );
};

const styles = themed(() => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 220 },
  button: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  glyph: { color: colors.accentText, fontSize: 13, fontWeight: '700' },
  track: { flex: 1, height: 4, borderRadius: 2, backgroundColor: `${colors.muted}40`, overflow: 'hidden' },
  fill: { height: 4, backgroundColor: colors.accent },
}));
