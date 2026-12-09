import { useEffect, useRef } from 'react';
import { Keyboard } from 'react-native';

/** Jeda agar tata letak sempat menyusut sebelum menggulir (area daftar mengecil bersamaan dengan keyboard muncul). */
const RESIZE_DELAY_MS = 60;

/**
 * Saat keyboard muncul, area daftar menyusut dari bawah sehingga pesan terakhir tertutup. Bila pembaca sedang berada di
 * pesan terakhir (isAtLatest), gulir ulang ke sana setelah tata letak menyusut; bila sedang membaca pesan lama, posisinya
 * dibiarkan. Kedua fungsi boleh dibuat ulang tiap render: yang dipakai selalu yang terbaru.
 */
export const useKeyboardStick = (isAtLatest: () => boolean, scrollToLatest: () => void) => {
  const latest = useRef({ isAtLatest, scrollToLatest });
  latest.current = { isAtLatest, scrollToLatest };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      if (!latest.current.isAtLatest()) return;
      clearTimeout(timer);
      timer = setTimeout(() => latest.current.scrollToLatest(), RESIZE_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, []);
};
