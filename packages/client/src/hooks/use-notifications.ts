import { useCallback, useState } from 'react';

import { createClientLogger } from '@/lib/client-logger';
import { getNotificationWorker } from '@/lib/notification-worker';
import { hasPushSubscription, testWebPush } from '@/lib/web-push';
import { useSettingsStore } from '@/stores/settings-store';

const log = createClientLogger('notifications');

type NotificationPermissionState = NotificationPermission | 'unsupported';

function readPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

/** True if browser supports the Notification API. */
export function isNotificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

/**
 * Play a short two-tone "ding" using the Web Audio API. No asset required.
 * Safe to call from a user gesture (test button) or after a notification dispatch.
 */
export function playNotificationSound(): void {
  try {
    const Ctx =
      window.AudioContext ||
      // SAFETY: webkitAudioContext is older Safari's prefixed AudioContext constructor, with the
      // same signature; the window type does not declare it, and it is undefined elsewhere.
      (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) {
      log.warn('audio sound skipped: no AudioContext');
      return;
    }
    const ctx: AudioContext = new Ctx();
    const now = ctx.currentTime;
    const tones: Array<{ freq: number; start: number; dur: number }> = [
      { freq: 880, start: 0, dur: 0.12 },
      { freq: 1320, start: 0.13, dur: 0.18 },
    ];
    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = tone.freq;
      const t0 = now + tone.start;
      const t1 = t0 + tone.dur;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.25, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t1);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t1 + 0.02);
    }
    setTimeout(() => ctx.close().catch(() => {}), 600);
  } catch (err) {
    log.warn('failed to play notification sound', { error: String(err) });
  }
}

/**
 * Show a desktop notification. No-op when unsupported, permission not granted,
 * the user's preference is disabled, or the tab is currently visible.
 */
export type NotificationResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'unsupported'
        | 'not-granted'
        | 'disabled'
        | 'viewing-thread'
        | 'push-enabled'
        | 'error';
      error?: string;
    };

/**
 * What to tell the user about a notification that was not shown: the browser's
 * own error when there is one, else the reason code.
 */
export function notificationFailureReason(
  result: Exclude<NotificationResult, { ok: true }>,
): string {
  return result.error || result.reason;
}

/** `renotify` is in the Notifications spec but missing from TypeScript's DOM types. */
type AlertingNotificationOptions = NotificationOptions & { renotify?: boolean };

/**
 * A tagged notification replaces the one with the same tag. Without `renotify`
 * the browser replaces it silently (no banner, no sound), so a thread's second
 * result, or a second test, would only update the entry in the notification
 * center. `renotify` without a tag is a TypeError, hence only with one.
 */
function notificationOptions(body: string, tag?: string): AlertingNotificationOptions {
  const options: AlertingNotificationOptions = {
    body,
    // Opaque PNG with a solid tile background. The favicon is a dark bunny on a
    // transparent ICO/SVG, which the OS notification daemon renders as a black
    // square — a dedicated opaque raster avoids that.
    icon: '/notification-icon.png',
  };
  if (tag) {
    options.tag = tag;
    options.renotify = true;
  }
  return options;
}

type AgentNotificationOpts = {
  tag?: string;
  url?: string;
  onClick?: () => void;
  force?: boolean;
  skipIfViewingThreadId?: string;
};

/** Why a notification must not be shown now, or null when it may be. */
function notificationBlocker(force: boolean | undefined): NotificationResult | null {
  if (!isNotificationsSupported()) {
    log.warn('notification skipped: unsupported');
    return { ok: false, reason: 'unsupported' };
  }
  if (Notification.permission !== 'granted') {
    log.warn('notification skipped: permission not granted', {
      permission: Notification.permission,
    });
    return { ok: false, reason: 'not-granted' };
  }
  if (force) return null;
  if (!useSettingsStore.getState().notificationsEnabled) {
    return { ok: false, reason: 'disabled' };
  }
  if (typeof document !== 'undefined' && !document.hidden) {
    return { ok: false, reason: 'viewing-thread' };
  }
  return null;
}

function playSoundIfEnabled(): void {
  if (useSettingsStore.getState().notificationSoundEnabled) playNotificationSound();
}

/**
 * A browser refuses to register a worker on an origin whose certificate it
 * does not trust (the dev client's self-signed HTTPS): the page then shows
 * the notification itself. Where only a worker may show one (phones), the
 * Notification constructor throws and the failure is reported.
 */
async function notificationWorkerOrNull(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return getNotificationWorker().catch((err) => {
    log.warn('notification worker unavailable, showing from the page', {
      error: String(err),
    });
    return null;
  });
}

function showPageNotification(
  title: string,
  options: AlertingNotificationOptions,
  opts: AgentNotificationOpts,
): void {
  const notif = new Notification(title, options);
  notif.onshow = () => log.info('notification shown', { title, tag: opts.tag });
  notif.onerror = (ev) =>
    log.warn('notification error event', { title, tag: opts.tag, ev: String(ev) });
  notif.onclose = () => log.info('notification closed', { title, tag: opts.tag });
  notif.onclick = () => {
    window.focus();
    notif.close();
    opts.onClick?.();
  };
  log.info('notification dispatched', { title, tag: opts.tag, force: !!opts.force });
}

async function dispatchNotification(
  title: string,
  body: string,
  opts: AgentNotificationOpts,
): Promise<NotificationResult> {
  if (await hasPushSubscription()) {
    if (!opts.force) return { ok: false, reason: 'push-enabled' };
    await testWebPush();
    return { ok: true };
  }
  const options = notificationOptions(body, opts.tag);
  const registration = await notificationWorkerOrNull();
  if (registration) {
    await registration.showNotification(title, {
      ...options,
      data: { url: opts.url ?? window.location.href },
    });
  } else {
    showPageNotification(title, options, opts);
  }
  playSoundIfEnabled();
  return { ok: true };
}

export async function showAgentNotification(
  title: string,
  body: string,
  opts: AgentNotificationOpts = {},
): Promise<NotificationResult> {
  const blocked = notificationBlocker(opts.force);
  if (blocked) return blocked;
  try {
    return await dispatchNotification(title, body, opts);
  } catch (err) {
    log.warn('failed to show notification', { error: String(err) });
    return { ok: false, reason: 'error', error: String(err) };
  }
}

/**
 * Hook for the settings UI. Exposes the current permission state and a
 * `requestPermission()` action that prompts the browser.
 */
export function useNotifications() {
  const [permission, setPermission] = useState<NotificationPermissionState>(readPermission);

  const requestPermission = useCallback(async (): Promise<NotificationPermissionState> => {
    if (!isNotificationsSupported()) return 'unsupported';
    const next = await Notification.requestPermission();
    setPermission(next);
    return next;
  }, []);

  return { permission, requestPermission, supported: isNotificationsSupported() };
}
