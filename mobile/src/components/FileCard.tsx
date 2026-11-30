import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFileSize, type FileMessageBody } from '../../../web/shared/file-core';
import { colors, themed, ui } from '../theme';

interface Props {
  file: FileMessageBody;
  /** Status unggah/unduh yang sedang berjalan; kosong bila tidak ada. */
  progress?: string;
  /** 0..1 untuk bar progres; tidak ada = tanpa bar. */
  fraction?: number;
  /** Sudah tersimpan di HP: tombol menjadi "Buka". */
  saved?: boolean;
  /** Belum terkirim: tombol unduh disembunyikan. */
  pending?: boolean;
  onPress: () => void;
}

/** Kartu dokumen di gelembung pesan: ikon ekstensi, nama, ukuran, tombol Unduh/Buka, dan progres. */
export const FileCard = ({ file, progress, fraction, saved, pending, onPress }: Props) => (
  <View style={{ gap: 4 }}>
    <View style={[ui.row, { gap: 10 }]}>
      <View style={styles.tile}>
        <Text style={styles.ext}>{(file.name.split('.').pop() ?? 'FILE').slice(0, 4).toUpperCase()}</Text>
      </View>
      <View style={{ flexShrink: 1, flexGrow: 1 }}>
        <Text numberOfLines={1} style={{ color: colors.text, fontWeight: '600' }}>{file.name}</Text>
        <Text style={[ui.muted, { fontSize: 12 }]}>{formatFileSize(file.size)}</Text>
      </View>
      {!pending ? (
        <Pressable
          onPress={onPress}
          disabled={Boolean(progress) && !saved}
          accessibilityRole="button"
          accessibilityLabel={`${saved ? 'Buka' : 'Unduh'} ${file.name}`}
          style={styles.button}>
          <Text style={{ color: colors.accent, fontWeight: '600' }}>{saved ? 'Buka' : 'Unduh'}</Text>
        </Pressable>
      ) : null}
    </View>
    {progress ? <Text style={[ui.muted, { fontSize: 12 }]}>{progress}</Text> : null}
    {progress && fraction !== undefined ? (
      <View style={[styles.track, { backgroundColor: colors.border }]}>
        <View style={[styles.fill, { backgroundColor: colors.accent, width: `${Math.round(fraction * 100)}%` }]} />
      </View>
    ) : null}
  </View>
);

const styles = themed(() => ({
  tile: { width: 42, height: 42, borderRadius: 10, backgroundColor: `${colors.accent}24`, alignItems: 'center', justifyContent: 'center' },
  ext: { color: colors.accent, fontWeight: '700', fontSize: 11 },
  button: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: colors.border },
  track: { height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 2 },
  fill: { height: 4, borderRadius: 2 },
}));
