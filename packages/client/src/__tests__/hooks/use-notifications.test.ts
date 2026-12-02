import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';

const pushMocks = (() => ({ hasPushSubscription: vi.fn(), testWebPush: vi.fn() }))();
mock.module('@/lib/web-push', () => pushMocks);

mock.module('@/stores/settings-store', () => ({
  useSettingsStore: {
    getState: () => ({
      notificationsEnabled: true,
      notificationSoundEnabled: false,
    }),
  },
}));

import {
  isNotificationsSupported,
  notificationFailureReason,
  showAgentNotification,
} from '@/hooks/use-notifications';

describe('use-notifications', () => {
  afterEach(() => unstubAllGlobals());

  beforeEach(() => {
    vi.restoreAllMocks();
    pushMocks.hasPushSubscription.mockResolvedValue(false);
  });

  test('isNotificationsSupported reflects Notification API presence', async () => {
    expect(typeof isNotificationsSupported()).toBe('boolean');
  });

  test('showAgentNotification returns not-granted when permission is default', async () => {
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: Object.assign(function NotificationMock() {}, { permission: 'default' }),
    });

    const result = await showAgentNotification('funny', 'Agent finished', { force: true });

    expect(result).toEqual({ ok: false, reason: 'not-granted' });
  });

  test('showAgentNotification shows when granted and tab is hidden', async () => {
    const instances: Array<{ title: string; body: string; onclick: (() => void) | null }> = [];
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: class {
        static permission = 'granted';
        title: string;
        body: string;
        onclick: (() => void) | null = null;
        constructor(title: string, opts?: NotificationOptions) {
          this.title = title;
          this.body = opts?.body ?? '';
          instances.push(this);
        }
        close() {}
      },
    });

    const onClick = vi.fn();
    const result = await showAgentNotification('funny — feat', 'Agent finished', {
      tag: 'agent-result-t1',
      onClick,
      force: true,
    });

    expect(result).toEqual({ ok: true });
    expect(instances[0].title).toBe('funny — feat');
    // jsdom does not implement window.focus().
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    instances[0].onclick?.();
    expect(focus).toHaveBeenCalled();
    expect(onClick).toHaveBeenCalled();
    focus.mockRestore();
  });

  test('showAgentNotification skips when tab is visible and not forced', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: Object.assign(function NotificationMock() {}, { permission: 'granted' }),
    });

    const result = await showAgentNotification('funny', 'Agent finished');

    expect(result).toEqual({ ok: false, reason: 'viewing-thread' });
  });
  test('uses the service worker on phones and includes the target thread URL', async () => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const register = vi.fn().mockResolvedValue({ active: {}, showNotification });
    stubGlobal('navigator', { serviceWorker: { register } });
    stubGlobal(
      'Notification',
      Object.assign(
        vi.fn(() => {
          throw new Error('Illegal constructor');
        }),
        { permission: 'granted' },
      ),
    );
    expect(
      await showAgentNotification('Finished', 'Agent finished', {
        force: true,
        url: '/projects/p1/threads/t1',
      }),
    ).toEqual({ ok: true });
    expect(showNotification).toHaveBeenCalledWith(
      'Finished',
      expect.objectContaining({ data: { url: '/projects/p1/threads/t1' } }),
    );
  });

  test('a tagged notification alerts again when it replaces one with the same tag', async () => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const register = vi.fn().mockResolvedValue({ active: {}, showNotification });
    stubGlobal('navigator', { serviceWorker: { register } });
    stubGlobal('Notification', { permission: 'granted' });

    await showAgentNotification('Finished', 'Agent finished', {
      force: true,
      tag: 'agent-result-t1',
    });
    expect(showNotification).toHaveBeenCalledWith(
      'Finished',
      expect.objectContaining({ tag: 'agent-result-t1', renotify: true }),
    );

    // renotify without a tag is a TypeError in the browser.
    await showAgentNotification('Finished', 'Agent finished', { force: true });
    expect(showNotification.mock.calls[1][1]).not.toHaveProperty('renotify');
  });

  test('reports service worker delivery failures', async () => {
    stubGlobal('navigator', {
      serviceWorker: { register: vi.fn().mockRejectedValue(new Error('Registration failed')) },
    });
    stubGlobal('Notification', { permission: 'granted' });
    expect(
      await showAgentNotification('Finished', 'Agent finished', { force: true }),
    ).toMatchObject({ ok: false, reason: 'error' });
  });

  test('shows from the page when the worker cannot be registered', async () => {
    // A self-signed HTTPS origin: register() rejects with a SecurityError.
    stubGlobal('navigator', {
      serviceWorker: { register: vi.fn().mockRejectedValue(new Error('SecurityError')) },
    });
    const shown: string[] = [];
    stubGlobal(
      'Notification',
      class {
        static permission = 'granted';
        constructor(title: string) {
          shown.push(title);
        }
      },
    );
    expect(await showAgentNotification('Finished', 'Agent finished', { force: true })).toEqual({
      ok: true,
    });
    expect(shown).toEqual(['Finished']);
  });

  test("a failure is worded with the browser's error, else its reason code", () => {
    expect(
      notificationFailureReason({ ok: false, reason: 'error', error: 'SecurityError: no worker' }),
    ).toBe('SecurityError: no worker');
    expect(notificationFailureReason({ ok: false, reason: 'not-granted' })).toBe('not-granted');
  });
});

test('suppresses local delivery when the browser already subscribes to push', async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  stubGlobal('Notification', Object.assign(vi.fn(), { permission: 'granted' }));
  pushMocks.hasPushSubscription.mockResolvedValue(true);
  expect(await showAgentNotification('funny', 'Finished')).toEqual({
    ok: false,
    reason: 'push-enabled',
  });
  unstubAllGlobals();
});
