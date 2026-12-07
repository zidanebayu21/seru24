import { useEffect, useRef } from 'react';
import { createDraftKeeper } from '../../../web/shared/draft-core';
import { readSetting, removeSetting, writeSetting } from './core';

/** Draf pesan untuk satu percakapan, disimpan di secure storage HP: dipulihkan saat layar dibuka, disimpan saat diketik dan saat ditutup. */
export const useDraft = (conversationId: string, draft: string, setDraft: (text: string) => void) => {
  const keeper = useRef(createDraftKeeper({ get: name => readSetting(name), set: (name, value) => (value ? writeSetting(name, value) : removeSetting(name)) }, conversationId));
  const typed = useRef(draft);
  typed.current = draft;

  useEffect(() => {
    const current = keeper.current;
    let cancelled = false;
    void current.load().then(saved => {
      if (!cancelled && saved && !typed.current) setDraft(saved);
    });
    return () => {
      cancelled = true;
      void current.flush();
    };
    // setDraft dari useState stabil; hanya dibaca ulang saat berganti percakapan
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  // render pertama (draf masih kosong) tidak disimpan, supaya tidak menimpa draf yang belum selesai dibaca
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    keeper.current.save(draft);
  }, [draft]);
};
