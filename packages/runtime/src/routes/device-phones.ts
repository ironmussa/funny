/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The phones that were connected to this runner, and the agents' requests for
 * one. Mounted by `device.ts`, whose middleware asks for a user.
 * - POST   /api/device/phones/:id/reconnect        — connect a paired phone again
 * - DELETE /api/device/phones/:id                  — disconnect it and take it off the list
 * - PUT    /api/device/phones/:id/helper           — keep the helper app on it, or take it off
 * - GET    /api/device/phone-requests/:id          — the caller's request, for its thread's card
 * - POST   /api/device/phone-requests/:id/decline  — say no; the thread is told
 */

import { type KnownPhone, phoneHelperBodySchema } from '@funny/shared/phone-connect';
import { Hono } from 'hono';

import type { ConnectedDevice } from '../services/device-automation/device-adb.js';
import { deviceLeases } from '../services/device-automation/device-lease-runtime.js';
import { knownPhones } from '../services/device-automation/known-phones.js';
import type { HonoEnv } from '../types/hono-env.js';

export const devicePhoneRoutes = new Hono<HonoEnv>();

/** The phones that were connected, each with the user's answer about the helper app. */
export const knownPhoneList = (devices: readonly ConnectedDevice[]): KnownPhone[] =>
  knownPhones()
    .list(devices)
    .map((phone) => ({ ...phone, helper: deviceLeases().helperState(phone.id) }));

const HELPER_REFUSALS = {
  away: 'The phone is not connected.',
  busy: 'The helper app is being installed. Answer on the phone first.',
};

devicePhoneRoutes.put('/:id/helper', async (c) => {
  const id = c.req.param('id');
  if (
    !knownPhones()
      .list([])
      .some((phone) => phone.id === id)
  ) {
    return c.json({ error: 'Phone not found' }, 404);
  }
  const parsed = phoneHelperBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const leases = deviceLeases();
  const refused = await (parsed.data.keep ? leases.keepHelper(id) : leases.dropHelper(id));
  return refused
    ? c.json({ error: HELPER_REFUSALS[refused] }, 409)
    : c.json({ helper: leases.helperState(id) });
});

devicePhoneRoutes.post('/:id/reconnect', async (c) => {
  const answer = await knownPhones().reconnect(c.req.param('id'));
  if (!answer) return c.json({ error: 'Phone not found' }, 404);
  if (answer.state === 'connected') void deviceLeases().phoneArrived();
  return c.json(answer);
});

devicePhoneRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  // Its helper app goes with it, also when the phone only comes back later.
  if (deviceLeases().helperState(id) === 'kept') await deviceLeases().dropHelper(id);
  return (await knownPhones().forget(id))
    ? c.json({ ok: true })
    : c.json({ error: 'Phone not found' }, 404);
});

export const devicePhoneRequestRoutes = new Hono<HonoEnv>();

devicePhoneRequestRoutes.get('/:id', (c) => {
  const request = deviceLeases().phoneRequest(c.get('userId')!, c.req.param('id'));
  return request ? c.json(request) : c.json({ error: 'Phone request not found' }, 404);
});

devicePhoneRequestRoutes.post('/:id/decline', (c) => {
  const request = deviceLeases().declinePhone(c.get('userId')!, c.req.param('id'));
  return request ? c.json(request) : c.json({ error: 'Phone request not found' }, 404);
});
