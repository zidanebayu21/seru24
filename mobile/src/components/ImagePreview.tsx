import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';
import { isPreviewableImage, type FileMessageBody } from '../../../web/shared/file-core';
import { deleteCachedFile, downloadToCache } from '../lib/files';
import { colors, themed } from '../theme';

// Hasil dekripsi disimpan sementara di cache privat aplikasi dan diingat per sesi layar, supaya gambar yang keluar-masuk
// layar (FlatList) tidak diunduh ulang. releaseImagePreviews() menghapus semuanya saat layar chat ditutup.
const previews = new Map<string, Promise<string>>();

export const releaseImagePreviews = () => {
  for (const path of previews.values()) void path.then(deleteCachedFile, () => undefined);
  previews.clear();
};

const previewPath = (file: FileMessageBody): Promise<string> => {
  let path = previews.get(file.id);
  if (!path) {
    path = downloadToCache(file);
    previews.set(file.id, path);
    path.catch(() => previews.delete(file.id));
  }
  return path;
};

/** Pratinjau gambar di gelembung: hanya raster aman dan ukuran terbatas (isPreviewableImage); gagal = tidak tampil. */
export const ImagePreview = ({ file }: { file: FileMessageBody }) => {
  const [uri, setUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isPreviewableImage(file)) {
      setFailed(true);
      return undefined;
    }
    let cancelled = false;
    previewPath(file)
      .then(path => {
        if (!cancelled) setUri(`file://${path}`);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  if (failed) return null;
  return uri ? (
    <Image source={{ uri }} style={styles.image} resizeMode="contain" accessibilityLabel={file.name} />
  ) : (
    <View style={styles.placeholder}>
      <ActivityIndicator color={colors.accent} />
    </View>
  );
};

const styles = themed(() => ({
  image: { width: 220, height: 220, borderRadius: 10, backgroundColor: `${colors.muted}20` },
  placeholder: { width: 220, height: 140, borderRadius: 10, backgroundColor: `${colors.muted}20`, alignItems: 'center', justifyContent: 'center' },
}));
