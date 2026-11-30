import React from 'react';
import { MenuItem, PopupMenu } from './PopupMenu';

export type AttachKind = 'files' | 'media' | 'camera';

interface Props {
  open: boolean;
  onClose: () => void;
  onPick: (kind: AttachKind) => void;
}

/** Pilihan lampiran: file/dokumen, foto dan video dari galeri, atau kamera. */
export const AttachMenu = ({ open, onClose, onPick }: Props) => {
  const choose = (kind: AttachKind) => () => {
    onClose();
    onPick(kind);
  };
  return (
    <PopupMenu open={open} onClose={onClose}>
      <MenuItem label="📄  File / dokumen" onPress={choose('files')} />
      <MenuItem label="🖼  Foto dan video" onPress={choose('media')} />
      <MenuItem label="📷  Kamera" onPress={choose('camera')} />
    </PopupMenu>
  );
};
