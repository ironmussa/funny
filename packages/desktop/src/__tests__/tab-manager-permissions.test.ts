/**
 * Regression: Electron grants every permission to a session without handlers,
 * so any page of the embedded browser got the camera, the microphone and the
 * clipboard without anyone being asked.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { DEFAULT_PROFILE_KEY } from '../relay/types.js';

type RequestHandler = (wc: null, permission: string, callback: (ok: boolean) => void) => void;
type CheckHandler = (wc: null, permission: string) => boolean;

class FakeSession {
  request: RequestHandler | null = null;
  check: CheckHandler | null = null;
  setUserAgent() {}
  on() {}
  setPermissionRequestHandler(handler: RequestHandler) {
    this.request = handler;
  }
  setPermissionCheckHandler(handler: CheckHandler) {
    this.check = handler;
  }

  /** What a page asking for `permission` gets; Electron grants it without a handler. */
  asks(permission: string): boolean {
    let granted = true;
    this.request?.(null, permission, (ok) => (granted = ok));
    return granted;
  }

  /** What a page reads as its current state of `permission`. */
  holds(permission: string): boolean {
    return this.check?.(null, permission) ?? true;
  }
}

const sessions = new Map<string, FakeSession>();

mock.module('electron', () => ({
  session: {
    fromPartition: (partition: string) => {
      const created = new FakeSession();
      sessions.set(partition, created);
      return created;
    },
  },
  // Imported by the module; no tab is opened here.
  WebContentsView: () => {},
}));

const { EmbeddedTabManager } = await import('../embedded-browser/tab-manager.js');

beforeEach(() => sessions.clear());

describe.each(['persistent', 'ephemeral'])('a page in the %s session', (kind) => {
  function openSession(): FakeSession {
    const manager = new EmbeddedTabManager({ window: { on: () => {} } as never });
    if (kind === 'persistent') manager.getSessionForContext(undefined, DEFAULT_PROFILE_KEY);
    else manager.createBrowserContext(DEFAULT_PROFILE_KEY);
    const [opened] = sessions.values();
    if (!opened) throw new Error('no session was created');
    return opened;
  }

  test.each([
    'media',
    'display-capture',
    'clipboard-read',
    'geolocation',
    'notifications',
    'openExternal',
    'hid',
    'a permission a later Electron adds',
  ])('is refused %s', (permission) => {
    const opened = openSession();
    expect(opened.asks(permission)).toBe(false);
    expect(opened.holds(permission)).toBe(false);
  });

  test.each(['fullscreen', 'clipboard-sanitized-write'])('keeps %s', (permission) => {
    const opened = openSession();
    expect(opened.asks(permission)).toBe(true);
    expect(opened.holds(permission)).toBe(true);
  });
});
