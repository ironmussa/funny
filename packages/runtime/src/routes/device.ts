/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * HTTP routes for the Device panel in the dock:
 * - GET  /api/device/status         — adb/emulator availability, connected devices, AVDs
 * - POST /api/device/start          — launch an AVD detached
 * - POST /api/device/stop           — stop a running emulator-*
 * - GET  /api/device/screen?serial= — live PNG frame from `adb exec-out screencap -p`
 * - POST /api/device/input          — forward tap, swipe, key, or text to `adb shell input`
 * - GET  /api/device/logs?serial=   — read recent `adb logcat` lines
 */

import { Hono } from 'hono';
import { z } from 'zod';

import {
  listAvds,
  listConnectedDevices,
  resolveAdbBinary,
  resolveEmulatorBinary,
  runAdb,
  runAdbBinary,
  spawnEmulatorAvd,
  stopEmulatorDevice,
} from '../services/device-automation/device-adb.js';
import { deviceAct, deviceLogs } from '../services/device-automation/device-tools.js';
import type { HonoEnv } from '../types/hono-env.js';
import { parseQuery } from '../validation/request.js';

export const deviceRoutes = new Hono<HonoEnv>();

deviceRoutes.use('*', async (c, next) => {
  if (!c.get('userId')) return c.json({ error: 'Unauthorized' }, 401);
  return next();
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

deviceRoutes.get('/status', async (c) => {
  const adbPath = resolveAdbBinary();
  const emulatorPath = resolveEmulatorBinary();
  if (!adbPath) {
    return c.json({ available: false, adbPath: null, emulatorPath, devices: [], avds: [] });
  }
  const [devicesRes, avdsRes] = await Promise.all([listConnectedDevices(), listAvds()]);
  return c.json({
    available: true,
    adbPath,
    emulatorPath,
    devices: devicesRes.unwrapOr([]),
    avds: avdsRes.unwrapOr([]),
  });
});

const startBodySchema = z.object({
  avd: z.string().trim().min(1).max(200),
  headless: z.boolean().optional(),
  wipeData: z.boolean().optional(),
});

deviceRoutes.post('/start', async (c) => {
  const parsed = startBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await spawnEmulatorAvd(parsed.data.avd, {
    headless: parsed.data.headless,
    wipeData: parsed.data.wipeData,
  });
  return res.match(
    ({ pid }) => c.json({ ok: true, pid: pid ?? null }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

const stopBodySchema = z.object({
  serial: z.string().trim().min(1).max(200),
});

deviceRoutes.post('/stop', async (c) => {
  const parsed = stopBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await stopEmulatorDevice(parsed.data.serial);
  return res.isOk()
    ? c.json({ ok: true })
    : c.json({ error: res.error.message, code: res.error.code }, 400);
});

deviceRoutes.get('/screen', async (c) => {
  const serial = c.req.query('serial')?.trim();
  if (!serial) return c.json({ error: 'Missing required query parameter: serial' }, 400);
  const res = await runAdbBinary(['exec-out', 'screencap', '-p'], { serial, timeoutMs: 10_000 });
  if (res.isErr()) return c.json({ error: res.error.message, code: res.error.code }, 502);
  const dims = pngDimensions(res.value);
  const headers = new Headers({
    'Content-Type': 'image/png',
    'Cache-Control': 'no-store',
  });
  if (dims) {
    headers.set('X-Device-Width', String(dims.width));
    headers.set('X-Device-Height', String(dims.height));
  }
  return new Response(new Uint8Array(res.value), { status: 200, headers });
});

const inputBodySchema = z.object({
  serial: z.string().trim().min(1).max(200),
  action: z.enum(['tap', 'long_press', 'swipe', 'type', 'key']),
  x: z.number().int().min(0).optional(),
  y: z.number().int().min(0).optional(),
  toX: z.number().int().min(0).optional(),
  toY: z.number().int().min(0).optional(),
  durationMs: z.number().int().min(50).max(5_000).optional(),
  key: z.string().max(64).optional(),
  text: z.string().max(1_000).optional(),
});

deviceRoutes.post('/input', async (c) => {
  const userId = c.get('userId')!;
  const parsed = inputBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await deviceAct({ userId, threadId: `panel:${userId}` }, parsed.data);
  return res.match(
    () => c.json({ ok: true }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

const logsQuerySchema = z.object({
  serial: z.string().trim().min(1),
  lines: z.coerce.number().int().min(1).max(500).optional(),
  level: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.enum(['V', 'D', 'I', 'W', 'E', 'F']))
    .optional(),
  clear: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

deviceRoutes.get('/logs', async (c) => {
  const userId = c.get('userId')!;
  const query = parseQuery(c, logsQuerySchema);
  if (query.isErr()) return c.json({ error: query.error.message }, 400);
  const { serial, lines = 120, level, clear } = query.value;
  if (clear) {
    const cleared = await runAdb(['logcat', '-c'], { serial });
    return cleared.match(
      () => c.json({ logs: '' }),
      (error) => c.json({ error: error.message }, 400),
    );
  }
  const res = await deviceLogs({ userId, threadId: `panel:${userId}` }, { serial, lines, level });
  return res.match(
    (items) => c.json({ logs: items[0]?.type === 'text' ? items[0].text : '' }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});
