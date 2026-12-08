import { describe, expect, test } from 'bun:test';

import type { KeyEvent } from '@gpuix/react';

import { dispatchWindowKeyDown, isToggleSidebarShortcut } from '../app-shortcuts';

function keyEvent(
  key: string,
  modifiers: Partial<{ ctrl: boolean; cmd: boolean; shift: boolean; alt: boolean }> = {},
): KeyEvent & { prevented: boolean } {
  const event: KeyEvent & { prevented: boolean } = {
    elementId: 0,
    eventType: 'keyDown',
    key,
    modifiers: { ctrl: false, cmd: false, shift: false, alt: false, ...modifiers },
    prevented: false,
    get defaultPrevented() {
      return event.prevented;
    },
    preventDefault() {
      event.prevented = true;
    },
    stopPropagation() {},
  };
  return event;
}

describe('isToggleSidebarShortcut', () => {
  test('accepts Ctrl+B and Cmd+B, as in the web client', () => {
    expect(isToggleSidebarShortcut(keyEvent('b', { ctrl: true }))).toBeTrue();
    expect(isToggleSidebarShortcut(keyEvent('B', { cmd: true }))).toBeTrue();
  });

  test('refuses B alone and B with Shift or Alt', () => {
    expect(isToggleSidebarShortcut(keyEvent('b'))).toBeFalse();
    expect(isToggleSidebarShortcut(keyEvent('b', { ctrl: true, shift: true }))).toBeFalse();
    expect(isToggleSidebarShortcut(keyEvent('b', { ctrl: true, alt: true }))).toBeFalse();
  });
});

describe('dispatchWindowKeyDown', () => {
  test('does nothing for a key no listener matches', () => {
    const event = keyEvent('x', { ctrl: true });
    dispatchWindowKeyDown(event);
    expect(event.prevented).toBeFalse();
  });
});
