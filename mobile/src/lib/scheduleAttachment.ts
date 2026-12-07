import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { safeFileName, splitByFileLimit } from '../../../web/shared/file-core';
import type { AttachKind } from '../components/AttachMenu';
import { discardIfTemporary, pickAttachments } from './attach';
import type { PickedFile } from './files';

/** Dokumen / pesan suara yang menunggu waktu jadwal dipilih. */
export interface ScheduleAttachment {
  file: PickedFile;
  label: string;
}

/**
 * Lampiran yang sedang dijadwalkan (dipakai ChatScreen dan GroupScreen). Salinan sementara di cache HP (rekaman suara,
 * foto kamera) dihapus saat jadwal selesai, dibatalkan, atau layar ditutup.
 */
export const useScheduleAttachment = () => {
  const [attachment, setAttachment] = useState<ScheduleAttachment | null>(null);
  const [progress, setProgress] = useState('');
  const current = useRef<ScheduleAttachment | null>(null);

  const hold = useCallback((next: ScheduleAttachment | null) => {
    if (current.current && current.current.file !== next?.file) discardIfTemporary(current.current.file);
    current.current = next;
    setAttachment(next);
    setProgress('');
  }, []);

  const release = useCallback(() => hold(null), [hold]);

  useEffect(() => () => {
    if (current.current) discardIfTemporary(current.current.file);
  }, []);

  return { attachment, progress, setProgress, hold, release };
};

/** Pilih satu lampiran untuk dijadwalkan; file lain yang ikut terpilih dibuang. */
export const pickScheduleAttachment = async (kind: AttachKind): Promise<ScheduleAttachment | null> => {
  const picked = await pickAttachments(kind);
  const { allowed, message } = splitByFileLimit(picked);
  if (message) Alert.alert('File terlalu besar', message);
  const [first] = allowed;
  picked.filter(file => file !== first).forEach(discardIfTemporary);
  return first ? { file: first, label: `📎 ${safeFileName(first.name)}` } : null;
};
