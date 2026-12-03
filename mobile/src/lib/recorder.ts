import { DeviceEventEmitter, NativeModules, PermissionsAndroid } from 'react-native';
import { voiceFileName } from '../../../web/shared/file-core';
import { stopVoice } from './audio';
import type { PickedFile } from './files';

// Perekam pesan suara (modul native Seru24Recorder, MediaRecorder AAC). Hasilnya berupa berkas di cache privat yang
// dikirim lewat jalur dokumen terenkripsi yang sama dengan file biasa, lalu dihapus (FileModule.deleteCached).

interface NativeRecorder {
  start: () => Promise<void>;
  stop: () => Promise<{ path: string; durationMs: number; size: number }>;
  cancel: () => void;
}

const native = NativeModules.Seru24Recorder as NativeRecorder | undefined;
const LIMIT_EVENT = 'seru24RecorderLimit';
/** Batas rekaman (sama dengan native dan web). */
export const MAX_RECORD_SECONDS = 300;

export const canRecord = () => Boolean(native);

/** Minta izin mikrofon lalu mulai merekam; onLimit dipanggil bila batas durasi tercapai. Hasilnya fungsi untuk berhenti mendengar. */
export const startRecording = async (onLimit: () => void): Promise<() => void> => {
  if (!native) throw new Error('Perekam suara tidak didukung di perangkat ini');
  const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
    title: 'Izin mikrofon',
    message: 'seru24 memakai mikrofon untuk merekam pesan suara.',
    buttonPositive: 'Izinkan',
  });
  if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error('Izin mikrofon ditolak. Aktifkan di Pengaturan > Aplikasi > seru24.');
  }
  stopVoice(); // suara yang sedang diputar dihentikan supaya tidak ikut terekam
  const subscription = DeviceEventEmitter.addListener(LIMIT_EVENT, onLimit);
  try {
    await native.start();
  } catch (error) {
    subscription.remove();
    throw error;
  }
  return () => subscription.remove();
};

/** Berhenti dan hasilkan file siap kirim; null bila terlalu pendek (kurang dari 1 detik). */
export const stopRecording = async (): Promise<PickedFile | null> => {
  if (!native) return null;
  try {
    const result = await native.stop();
    return {
      uri: `file://${result.path}`,
      name: voiceFileName(Math.round(result.durationMs / 1000), 'm4a'),
      size: result.size,
      mime: 'audio/mp4',
    };
  } catch (error) {
    // not_recording: sudah dihentikan panggilan lain (batas durasi dan tombol kirim bersamaan), bukan kegagalan
    const code = (error as { code?: string }).code;
    if (code === 'too_short' || code === 'not_recording') return null;
    throw error;
  }
};

export const cancelRecording = () => native?.cancel();
