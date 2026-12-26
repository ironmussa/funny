/* System notifications and Web Push; no offline caching. */
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

// Without this, a page opened before the worker stays uncontrolled, and the
// browser refuses to navigate it from a notification's click.
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/** Show `url` in `client`; false when the browser refuses. */
async function showInWindow(client, url) {
  try {
    if (client.url !== url) await client.navigate(url);
    await client.focus();
    return true;
  } catch {
    return false;
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const client = windows.find((window) => window.url === url.href) ?? windows[0];
      if (client && (await showInWindow(client, url.href))) return;
      await self.clients.openWindow(url.href);
    })(),
  );
});

/**
 * A push payload field when it is a string, else `fallback`. This is a service
 * worker script (plain JS, no type guards), so it compares with `String(value)`:
 * only a primitive string equals its own string form.
 */
function readText(value, fallback) {
  try {
    return String(value) === value ? value : fallback;
  } catch {
    // String() throws on some objects (no prototype, a throwing toString): not text.
    return fallback;
  }
}

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    /* Use a visible fallback. */
  }
  const title = readText(payload?.title, 'funny');
  event.waitUntil(
    self.registration.showNotification(title, {
      body: readText(payload?.body, 'Agent update'),
      icon: '/notification-icon.png',
      tag: readText(payload?.tag, 'agent-update'),
      // Alert again when a notification with this tag is still shown; without
      // it the browser replaces it silently (no banner, no sound).
      renotify: true,
      data: { url: readText(payload?.url, '/') },
    }),
  );
});
