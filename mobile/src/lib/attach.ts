import { deleteCachedFile, pickFiles, pickMedia, takePhoto, type PickedFile } from './files';
import type { AttachKind } from '../components/AttachMenu';

/** Ambil file sesuai pilihan lampiran (dokumen, galeri, atau kamera); kosong bila dibatalkan. */
export const pickAttachments = async (kind: AttachKind): Promise<PickedFile[]> => {
  if (kind === 'camera') {
    const photo = await takePhoto();
    return photo ? [photo] : [];
  }
  return kind === 'media' ? pickMedia() : pickFiles();
};

/** Berkas sementara di cache aplikasi (foto kamera, salinan "Bagikan") dihapus sesudah dikirim; content:// dibiarkan. */
export const discardIfTemporary = (file: PickedFile) => {
  if (file.uri.startsWith('file://')) void deleteCachedFile(file.uri.replace(/^file:\/\//, ''));
};
