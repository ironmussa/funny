import { describe, expect, test } from 'bun:test';

import { isAppShortcutKey } from '@/lib/app-shortcut-keys';

function key(
  k: string,
  mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean; code?: string } = {},
): KeyboardEvent {
  return {
    key: k,
    code: mods.code ?? '',
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    metaKey: !!mods.meta,
  } as KeyboardEvent;
}

// The terminal lets these keys through to the window so the app's shortcuts
// work while a terminal has focus (xterm would otherwise swallow them).
describe('isAppShortcutKey', () => {
  test.each([
    ['command palette', key('k', { ctrl: true })],
    ['command palette (Ctrl+Shift+P)', key('P', { ctrl: true, shift: true })],
    ['file search', key('p', { ctrl: true })],
    ['project settings', key(',', { ctrl: true })],
    ['new thread', key('n', { alt: true })],
    ['new scratch thread', key('s', { alt: true })],
    ['files panel', key('f', { alt: true })],
    ['thread history', key('ArrowLeft', { alt: true })],
    ['thread nav', key(']', { alt: true })],
    ['thread search', key('L', { ctrl: true, shift: true })],
    ['terminal toggle', key('`', { ctrl: true, code: 'Backquote' })],
  ])('%s belongs to the app', (_name, e) => {
    expect(isAppShortcutKey(e)).toBe(true);
  });

  test.each([
    ['plain letter', key('a')],
    ['question mark', key('?', { shift: true })],
    ['Ctrl+C', key('c', { ctrl: true })],
    ['Ctrl+D', key('d', { ctrl: true })],
    ['Ctrl+R', key('r', { ctrl: true })],
    ['Alt+B', key('b', { alt: true })],
    ['Enter', key('Enter')],
  ])('%s stays with the shell', (_name, e) => {
    expect(isAppShortcutKey(e)).toBe(false);
  });
});
