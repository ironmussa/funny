import type { PushSubscriptionBody } from '@funny/shared/contracts/push';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { trpc, trpcCall } from './api/_trpc';
import { getNotificationWorker } from './notification-worker';

/** Push calls throw on failure: the settings UI reports the message. */
async function unwrapPush<T>(call: ResultAsync<T, DomainError>): Promise<T> {
  const result = await call;
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
}

export function supportsWebPush(): boolean {
  return typeof window !== 'undefined' && 'PushManager' in window && 'serviceWorker' in navigator;
}

/** True when `subscription` was made with the server key `key` (or the browser does not say). */
function hasServerKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current) return true;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, i) => byte === key[i]);
}

export async function hasPushSubscription(): Promise<boolean> {
  if (!supportsWebPush()) return false;
  const registration = await navigator.serviceWorker.getRegistration('/');
  return !!(await registration?.pushManager.getSubscription());
}

export async function enableWebPush(): Promise<void> {
  if (!supportsWebPush()) throw new Error('Web Push is unavailable in this browser');
  const { publicKey } = await unwrapPush(trpcCall(() => trpc.push.config.query()));
  if (!publicKey) throw new Error('Web Push is not configured on the server');
  const registration = await getNotificationWorker();
  const encoded = publicKey.replace(/-/g, '+').replace(/_/g, '/');
  const key = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !hasServerKey(subscription, key)) {
    // Made with another server key (the server's VAPID keys changed): the push
    // service refuses every message signed with the new key (403), so replace it.
    const { endpoint } = subscription;
    await trpcCall(() => trpc.push.unsubscribe.mutate({ endpoint }));
    await subscription.unsubscribe();
    subscription = null;
  }
  const existing = subscription;
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
  }
  try {
    await unwrapPush(
      // SAFETY: a PushSubscription's toJSON() always carries its endpoint and the
      // p256dh / auth keys; the procedure's pushSubscriptionBody schema checks them.
      trpcCall(() => trpc.push.subscribe.mutate(subscription.toJSON() as PushSubscriptionBody)),
    );
  } catch (error) {
    if (!existing) await subscription.unsubscribe();
    throw error;
  }
}

export async function disableWebPush(): Promise<void> {
  if (!supportsWebPush()) return;
  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await unwrapPush(
    trpcCall(() => trpc.push.unsubscribe.mutate({ endpoint: subscription.endpoint })),
  );
  await subscription.unsubscribe();
}

export async function testWebPush(): Promise<void> {
  await enableWebPush();
  const registration = await getNotificationWorker();
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) throw new Error('Push subscription unavailable');
  await unwrapPush(trpcCall(() => trpc.push.test.mutate({ endpoint: subscription.endpoint })));
}

/**
 * Logout: stop this browser receiving the signed-out user's notifications.
 * The server record goes first (it needs the session, which may already be
 * gone after a 401); the browser subscription is dropped either way.
 */
export async function dropWebPushSubscription(): Promise<void> {
  if (!supportsWebPush()) return;
  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await trpcCall(() => trpc.push.unsubscribe.mutate({ endpoint: subscription.endpoint }));
  await subscription.unsubscribe();
}
