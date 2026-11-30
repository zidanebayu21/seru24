import { NativeModules } from 'react-native';
import type { PickedFile } from './files';

// "Bagikan ke seru24" dari aplikasi lain (modul native Seru24Share): teks dan/atau file yang dibagikan, sudah disalin
// ke cache privat aplikasi sehingga tetap bisa dibaca setelah izin sementara dari pengirim habis.

export interface PendingShare {
  text?: string;
  files: PickedFile[];
  /** File yang dilewati (terlalu besar, tidak terbaca, atau melebihi 10 file). */
  skipped: number;
}

interface NativeShare {
  getPending: () => Promise<{ text?: string; files?: PickedFile[]; skipped?: number } | null>;
  clearShared: () => Promise<boolean>;
}

const native = NativeModules.Seru24Share as NativeShare | undefined;

/** Isi bagikan yang menunggu (hanya dikembalikan sekali); null bila tidak ada. */
export const getPendingShare = async (): Promise<PendingShare | null> => {
  if (!native) return null;
  const pending = await native.getPending().catch(() => null);
  if (!pending) return null;
  const files = pending.files ?? [];
  if (!pending.text && files.length === 0) return null;
  return { text: pending.text, files, skipped: pending.skipped ?? 0 };
};

/** Hapus semua salinan sementara hasil bagikan (alur selesai atau dibatalkan). */
export const clearShared = () => native?.clearShared().catch(() => false);
