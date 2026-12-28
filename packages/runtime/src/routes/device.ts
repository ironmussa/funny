/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * HTTP routes for the Device panel in the dock:
 * - GET  /api/device/status         — adb/emulator availability, connected devices, phones with a problem, AVDs, reservations
 * - /api/device/pairing             — connect a phone over Wi-Fi (device-pairing.ts)
 * - /api/device/phones, /phone-requests — known phones, agents' requests for one (device-phones.ts)
 * - POST /api/device/start          — launch an AVD detached, or an iOS simulator (ios-devices.ts)
 * - POST /api/device/stop           — stop a running emulator-* or simulator
 * - POST /api/device/release        — take a device back from the thread that reserved it
 * - POST /api/device/leave-line     — take a thread out of the line for an emulator
 * - GET  /api/device/screen?serial= — one frame (scaled JPEG, see device-screen.ts)
 * - POST /api/device/stream         — start, renew or stop the live video (device-stream.ts)
 * - POST /api/device/input          — forward tap, swipe, key, or text to `adb shell input`; pinch with two fingers
 * - GET  /api/device/logs?serial=   — read recent `adb logcat` lines
 * - GET  /api/device/emulator?serial= — a running emulator's network profile and snapshots
 * - POST /api/device/emulator       — rotate, change the network, save/load/delete a snapshot
 */

import { deviceTouchBodySchema } from '@funny/shared/device-touch';
import { emulatorControlBodySchema } from '@funny/shared/emulator-controls';
import { isIosDevice } from '@funny/shared/ios-device';
import { DEFAULT_STREAM_QUALITY, STREAM_QUALITIES } from '@funny/shared/stream-quality';
import { Hono } from 'hono';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { coldBootAvds } from '../services/device-automation/avd-config.js';
import {
  listAvds,
  phoneProblems,
  resolveAdbBinary,
  resolveEmulatorBinary,
  runAdb,
  spawnEmulatorAvd,
  stopEmulatorDevice,
} from '../services/device-automation/device-adb.js';
import { deviceLeases } from '../services/device-automation/device-lease-runtime.js';
import {
  captureDeviceFrame,
  type DeviceFrame,
} from '../services/device-automation/device-screen.js';
import { deviceStream } from '../services/device-automation/device-stream.js';
import { deviceAct, deviceLogs, panelContext } from '../services/device-automation/device-tools.js';
import { deviceTouch } from '../services/device-automation/device-touch.js';
import {
  controlEmulator,
  readEmulatorState,
} from '../services/device-automation/emulator-controls.js';
import { iosDevices } from '../services/device-automation/ios-devices.js';
import { captureIosFrame } from '../services/device-automation/ios-screen.js';
import { iosTouch } from '../services/device-automation/ios-touch.js';
import { hasXcode } from '../services/device-automation/ios-xcode.js';
import { listIdentifiedDevices } from '../services/device-automation/known-phones.js';
import { onePerPhone } from '../services/device-automation/phone-identity.js';
import {
  canConnectPhone,
  isAndroidSandbox,
} from '../services/device-automation/sandbox-android.js';
import { DEVICE_STREAM_PROFILES } from '../services/stream-profiles.js';
import type { HonoEnv } from '../types/hono-env.js';
import { parseQuery } from '../validation/request.js';
import { devicePairingRoutes } from './device-pairing.js';
import { devicePhoneRequestRoutes, devicePhoneRoutes, knownPhoneList } from './device-phones.js';

export const deviceRoutes = new Hono<HonoEnv>();

deviceRoutes.use('*', async (c, next) => {
  if (!c.get('userId')) return c.json({ error: 'Unauthorized' }, 401);
  return next();
});

deviceRoutes.get('/status', async (c) => {
  const adbPath = resolveAdbBinary();
  const emulatorPath = resolveEmulatorBinary();
  const ios = iosDevices();
  if (!adbPath && !hasXcode()) {
    return c.json({ available: false, adbPath: null, emulatorPath, devices: [], avds: [] });
  }
  const [devicesRes, avdsRes, simulators] = await Promise.all([
    listIdentifiedDevices(),
    listAvds(),
    ios.simulators(),
  ]);
  const avds = avdsRes.unwrapOr([]);
  // A phone connected by USB and by Wi-Fi is one device.
  const devices = onePerPhone(devicesRes.unwrapOr([]));
  return c.json({
    available: true,
    adbPath,
    emulatorPath,
    devices,
    // What to fix on a phone that is plugged in and left out of the panel.
    phoneProblems: phoneProblems(devices),
    // This runner can connect a phone; a sandbox's Android is fixed.
    phoneConnect: adbPath !== null && canConnectPhone(),
    // The phones that were connected, also the ones that are away now.
    phones: canConnectPhone() ? knownPhoneList(devices) : [],
    avds,
    // Those of a Mac with Xcode, running or not.
    simulators,
    // Their own configuration starts them cold: the panel offers no "save state" for them.
    coldBootAvds: await coldBootAvds(avds),
    // A sandbox's Android is its thread's alone: nothing to reserve or wait for.
    reservations: isAndroidSandbox()
      ? null
      : await deviceLeases().overview(c.get('userId')!, devices),
  });
});

deviceRoutes.route('/pairing', devicePairingRoutes);
deviceRoutes.route('/phones', devicePhoneRoutes);
deviceRoutes.route('/phone-requests', devicePhoneRequestRoutes);

const startBodySchema = z.object({
  avd: z.string().trim().min(1).max(200),
  headless: z.boolean().optional(),
  saveState: z.boolean().optional(),
  coldBoot: z.boolean().optional(),
  wipeData: z.boolean().optional(),
});

deviceRoutes.post('/start', async (c) => {
  const parsed = startBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const { avd, ...options } = parsed.data;
  const problem = await deviceLeases().startProblem(avd);
  if (problem) return c.json({ error: problem, code: 'device-in-use' }, 400);
  const simulator = (await iosDevices().simulators()).find(({ label }) => label === avd);
  const res = simulator
    ? await iosDevices()
        .boot(simulator.udid, options.headless)
        .map(() => ({ pid: undefined }))
    : await spawnEmulatorAvd(avd, options);
  return res.match(
    ({ pid }) => c.json({ ok: true, pid: pid ?? null }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

const serialBodySchema = z.object({
  serial: z.string().trim().min(1).max(200),
});

deviceRoutes.post('/stop', async (c) => {
  const parsed = serialBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const { serial } = parsed.data;
  // The thread that holds it is told the user did this, not that the emulator crashed.
  const stopping = (await deviceLeases().release(serial)).unwrapOr(false);
  if (stopping) return c.json({ ok: true });
  const res = isIosDevice(serial)
    ? await iosDevices()
        .stop(serial)
        .map(() => 'OK')
    : await stopEmulatorDevice(serial);
  return res.match(
    () => c.json({ ok: true }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

deviceRoutes.post('/release', async (c) => {
  const parsed = serialBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await deviceLeases().release(parsed.data.serial);
  return res.match(
    () => c.json({ ok: true }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

const leaveLineBodySchema = z.object({ threadId: z.string().trim().min(1).max(200) });

deviceRoutes.post('/leave-line', async (c) => {
  const parsed = leaveLineBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await deviceLeases().removeFromLine(parsed.data.threadId);
  return res.match(
    () => c.json({ ok: true }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

/** A captured frame as a response, with the device's size (not the picture's) for mapping taps. */
function frameResponse({ bytes, contentType, width, height }: DeviceFrame): Response {
  const headers = new Headers({ 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  if (width && height) {
    headers.set('X-Device-Width', String(width));
    headers.set('X-Device-Height', String(height));
  }
  return new Response(new Uint8Array(bytes), { status: 200, headers });
}

const streamQualitySchema = z.enum(STREAM_QUALITIES);

const screenQuerySchema = z.object({
  serial: z.string().trim().min(1),
  /** How sharp the capture is (`stream-profiles.ts`). */
  quality: streamQualitySchema.default(DEFAULT_STREAM_QUALITY),
});

/** Last screen-capture error code logged per serial, to log once per failing streak. */
const lastScreenErrorBySerial = new Map<string, string>();

deviceRoutes.get('/screen', async (c) => {
  const query = parseQuery(c, screenQuerySchema);
  if (query.isErr()) return c.json({ error: query.error.message }, 400);
  const { serial, quality } = query.value;
  deviceLeases().viewed(serial);
  const { jpeg } = DEVICE_STREAM_PROFILES[quality];
  const frame = await (isIosDevice(serial) ? captureIosFrame : captureDeviceFrame)(serial, jpeg);
  return frame.match(
    (captured) => {
      lastScreenErrorBySerial.delete(serial);
      return frameResponse(captured);
    },
    (error) => {
      if (lastScreenErrorBySerial.get(serial) !== error.code) {
        lastScreenErrorBySerial.set(serial, error.code);
        log.warn('Device screen capture failed', {
          namespace: 'device',
          serial,
          code: error.code,
          error: error.message,
        });
      }
      return c.json({ error: error.message, code: error.code }, 502);
    },
  );
});

const streamBodySchema = z.object({
  action: z.enum(['start', 'stop']),
  serial: z.string().trim().min(1).max(200),
  /** How sharp the video is; another level starts the device's recorder again. */
  quality: streamQualitySchema.optional(),
  /** The browser needs a keyframe (it just opened, or lost a frame). */
  fresh: z.boolean().optional(),
});

/**
 * The live video of a device's screen, sent to the caller's browsers as
 * `device-session:stream` events. The panel calls `start` again every few
 * seconds while it shows the device; a stream nobody renews stops.
 */
deviceRoutes.post('/stream', async (c) => {
  const userId = c.get('userId')!;
  const parsed = streamBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const { action, serial, quality, fresh } = parsed.data;
  if (isIosDevice(serial)) {
    // Its screen comes as pictures (`GET /screen`), which the panel shows without a video.
    if (action === 'start') deviceLeases().viewed(serial);
    return c.json(
      action === 'stop'
        ? { state: 'stopped' }
        : { state: 'unavailable', reason: 'An iOS device sends no video here.' },
    );
  }
  if (action === 'stop') {
    deviceStream.stop(userId, serial);
    return c.json({ state: 'stopped' });
  }
  deviceLeases().viewed(serial);
  return c.json(await deviceStream.start(userId, { serial, quality, fresh }));
});

const inputBodySchema = z.object({
  serial: z.string().trim().min(1).max(200),
  action: z.enum(['tap', 'long_press', 'swipe', 'type', 'key', 'pinch']),
  x: z.number().int().min(0).optional(),
  y: z.number().int().min(0).optional(),
  toX: z.number().int().min(0).optional(),
  toY: z.number().int().min(0).optional(),
  durationMs: z.number().int().min(50).max(5_000).optional(),
  /** For pinch: above 1 zooms in. */
  scale: z.number().min(0.2).max(5).optional(),
  key: z.string().max(64).optional(),
  text: z.string().max(1_000).optional(),
});

deviceRoutes.post('/input', async (c) => {
  const userId = c.get('userId')!;
  const parsed = inputBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await deviceAct(panelContext(userId), parsed.data);
  return res.match(
    () => c.json({ ok: true }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

/**
 * Live touch from the panel: a gesture's operations as they happen. Answers once
 * they ran, so the panel sends the next batch only then (`device-touch.ts`).
 */
deviceRoutes.post('/touch', async (c) => {
  const parsed = deviceTouchBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const { serial, ops } = parsed.data;
  const res = await (isIosDevice(serial) ? iosTouch : deviceTouch).apply(serial, ops);
  return res.match(
    () => c.json({ ok: true }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

const emulatorQuerySchema = z.object({ serial: z.string().trim().min(1).max(200) });

deviceRoutes.get('/emulator', async (c) => {
  const query = parseQuery(c, emulatorQuerySchema);
  if (query.isErr()) return c.json({ error: query.error.message }, 400);
  const res = await readEmulatorState(query.value.serial);
  return res.match(
    (state) => c.json(state),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});

/** One control of a running emulator (`emulator-controls.ts`); answers its state afterwards. */
deviceRoutes.post('/emulator', async (c) => {
  const parsed = emulatorControlBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const res = await controlEmulator(parsed.data);
  return res.match(
    (state) => c.json(state),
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
  if (isIosDevice(serial)) {
    const res = await deviceLogs(panelContext(userId), { serial, lines, level, clear });
    return res.match(
      ([shown]) => c.json({ logs: !clear && shown?.type === 'text' ? shown.text : '' }),
      (error) => c.json({ error: error.message, code: error.code }, 400),
    );
  }
  if (clear) {
    const cleared = await runAdb(['logcat', '-c'], { serial });
    return cleared.match(
      () => c.json({ logs: '' }),
      (error) => c.json({ error: error.message }, 400),
    );
  }
  const res = await deviceLogs(panelContext(userId), { serial, lines, level });
  return res.match(
    (items) => c.json({ logs: items[0]?.type === 'text' ? items[0].text : '' }),
    (error) => c.json({ error: error.message, code: error.code }, 400),
  );
});
