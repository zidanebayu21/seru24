import React from 'react';
import { Keyboard } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { useKeyboardStick } from '../src/lib/useKeyboardStick';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DELAY_MS = 60;

interface ProbeProps {
  atLatest: boolean;
  scroll: () => void;
}
const Probe = ({ atLatest, scroll }: ProbeProps) => {
  useKeyboardStick(() => atLatest, scroll);
  return null;
};

describe('useKeyboardStick', () => {
  let showKeyboard: () => void;
  const remove = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    remove.mockClear();
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((_event: string, listener: () => void) => {
      showKeyboard = listener;
      return { remove };
    }) as unknown as typeof Keyboard.addListener);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('menggulir ke pesan terakhir setelah jeda saat keyboard muncul dan pembaca di bawah', () => {
    const scroll = jest.fn();
    act(() => {
      TestRenderer.create(React.createElement(Probe, { atLatest: true, scroll }));
    });
    showKeyboard();
    expect(scroll).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(DELAY_MS);
    });
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('tidak menggulir bila pembaca sedang membaca pesan lama', () => {
    const scroll = jest.fn();
    act(() => {
      TestRenderer.create(React.createElement(Probe, { atLatest: false, scroll }));
    });
    showKeyboard();
    act(() => {
      jest.advanceTimersByTime(DELAY_MS * 5);
    });
    expect(scroll).not.toHaveBeenCalled();
  });

  it('memakai fungsi dari render terakhir tanpa mendaftar ulang pendengar', () => {
    const first = jest.fn();
    const second = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Probe, { atLatest: true, scroll: first }));
    });
    act(() => {
      renderer.update(React.createElement(Probe, { atLatest: true, scroll: second }));
    });
    expect(Keyboard.addListener).toHaveBeenCalledTimes(1);
    showKeyboard();
    act(() => {
      jest.advanceTimersByTime(DELAY_MS);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keyboard muncul berulang cepat hanya menggulir sekali', () => {
    const scroll = jest.fn();
    act(() => {
      TestRenderer.create(React.createElement(Probe, { atLatest: true, scroll }));
    });
    showKeyboard();
    showKeyboard();
    act(() => {
      jest.advanceTimersByTime(DELAY_MS);
    });
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('melepas pendengar dan membatalkan jeda saat dilepas dari layar', () => {
    const scroll = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Probe, { atLatest: true, scroll }));
    });
    showKeyboard();
    act(() => {
      renderer.unmount();
    });
    expect(remove).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(DELAY_MS * 5);
    });
    expect(scroll).not.toHaveBeenCalled();
  });
});
