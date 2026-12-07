import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelRecording, canRecord, startRecording, stopRecording } from './recorder';
import { deleteCachedFile, type PickedFile } from './files';

/**
 * Perekam pesan suara untuk satu layar: status rekam dan hitungan detik, batalkan, dan kirim hasilnya lewat onFile.
 * Berkas rekaman sementara selalu dihapus sesudahnya (terkirim, gagal, atau dibatalkan).
 */
export const useVoiceRecorder = (onFile: (file: PickedFile) => Promise<void>, onError: (message: string) => void) => {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const stopListening = useRef<(() => void) | null>(null);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const finishRef = useRef<() => Promise<void>>(async () => undefined);

  const reset = useCallback(() => {
    if (ticker.current) clearInterval(ticker.current);
    ticker.current = null;
    stopListening.current?.();
    stopListening.current = null;
    setRecording(false);
    setSeconds(0);
  }, []);

  const cancel = useCallback(() => {
    cancelRecording();
    reset();
  }, [reset]);

  /** Hentikan rekaman dan kembalikan filenya tanpa mengirim (mis. untuk dijadwalkan); pemanggil menghapus salinannya. */
  const stop = useCallback(async (): Promise<PickedFile | null> => {
    reset();
    try {
      return await stopRecording();
    } catch (error) {
      onError(error instanceof Error && error.message ? error.message : 'Rekaman gagal');
      return null;
    }
  }, [onError, reset]);

  const finish = useCallback(async () => {
    reset();
    try {
      const file = await stopRecording();
      if (!file) return;
      try {
        await onFile(file);
      } finally {
        void deleteCachedFile(file.uri.replace(/^file:\/\//, ''));
      }
    } catch (error) {
      onError(error instanceof Error && error.message ? error.message : 'Rekaman gagal');
    }
  }, [onError, onFile, reset]);
  finishRef.current = finish;

  const start = useCallback(async () => {
    try {
      stopListening.current = await startRecording(() => void finishRef.current());
      const startedAt = Date.now();
      setSeconds(0);
      setRecording(true);
      ticker.current = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 250);
    } catch (error) {
      onError(error instanceof Error && error.message ? error.message : 'Mikrofon tidak bisa dipakai');
    }
  }, [onError]);

  useEffect(() => cancel, [cancel]);

  return { recording, seconds, available: canRecord(), start, cancel, finish, stop };
};
