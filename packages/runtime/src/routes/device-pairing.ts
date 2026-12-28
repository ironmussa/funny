/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Connecting a phone over Wi-Fi, for the "Connect phone" dialog. Mounted by
 * `device.ts`, whose middleware asks for a user; each one sees their own only.
 * - GET    /api/device/pairing     — the caller's pairing, discovery, the runner's host, an unreadable USB device
 * - POST   /api/device/pairing     — start one; the only answer that holds the QR code's text
 * - DELETE /api/device/pairing/:id — cancel it
 */

import { type PhonePairingOverview, phonePairingStartSchema } from '@funny/shared/phone-connect';
import { Hono } from 'hono';

import { phonePairing } from '../services/device-automation/phone-pairing.js';
import { canConnectPhone } from '../services/device-automation/sandbox-android.js';
import { usbFault } from '../services/device-automation/usb-fault.js';
import type { HonoEnv } from '../types/hono-env.js';

export const devicePairingRoutes = new Hono<HonoEnv>();

devicePairingRoutes.get('/', async (c) => {
  const [overview, usbUnreadable] = await Promise.all([
    phonePairing.overview(c.get('userId')!),
    canConnectPhone() ? usbFault() : false,
  ]);
  return c.json({ ...overview, usbUnreadable } satisfies PhonePairingOverview);
});

devicePairingRoutes.post('/', async (c) => {
  const parsed = phonePairingStartSchema.safeParse(await c.req.json().catch(() => null));
  // Which field is wrong, never its value: the body may hold the code.
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    return c.json({ error: `Invalid pairing request: ${fields.join(', ')}` }, 400);
  }
  const started = await phonePairing.start(c.get('userId')!, parsed.data);
  c.header('Cache-Control', 'no-store');
  return started.match(
    (answer) => c.json(answer),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

devicePairingRoutes.delete('/:id', (c) =>
  phonePairing.cancel(c.get('userId')!, c.req.param('id'))
    ? c.json({ ok: true })
    : c.json({ error: 'Pairing not found' }, 404),
);
