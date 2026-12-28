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
 * - GET    /api/device/phone-requests/:id          — the caller's request, for its thread's card
 * - POST   /api/device/phone-requests/:id/decline  — say no; the thread is told
 */

import { Hono } from 'hono';

import { deviceLeases } from '../services/device-automation/device-lease-runtime.js';
import { knownPhones } from '../services/device-automation/known-phones.js';
import type { HonoEnv } from '../types/hono-env.js';

export const devicePhoneRoutes = new Hono<HonoEnv>();

devicePhoneRoutes.post('/:id/reconnect', async (c) => {
  const answer = await knownPhones().reconnect(c.req.param('id'));
  if (!answer) return c.json({ error: 'Phone not found' }, 404);
  if (answer.state === 'connected') void deviceLeases().phoneArrived();
  return c.json(answer);
});

devicePhoneRoutes.delete('/:id', async (c) =>
  (await knownPhones().forget(c.req.param('id')))
    ? c.json({ ok: true })
    : c.json({ error: 'Phone not found' }, 404),
);

export const devicePhoneRequestRoutes = new Hono<HonoEnv>();

devicePhoneRequestRoutes.get('/:id', (c) => {
  const request = deviceLeases().phoneRequest(c.get('userId')!, c.req.param('id'));
  return request ? c.json(request) : c.json({ error: 'Phone request not found' }, 404);
});

devicePhoneRequestRoutes.post('/:id/decline', (c) => {
  const request = deviceLeases().declinePhone(c.get('userId')!, c.req.param('id'));
  return request ? c.json(request) : c.json({ error: 'Phone request not found' }, 404);
});
