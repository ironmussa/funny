/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * GET /api/desktop/availability: whether this runner can give agents the
 * `funny_desktop` tools (agent-desktop installed, a graphical session, the
 * accessibility bus answering). The Preferences switch shows it, so a user who
 * turns the tools on knows why nothing happens. Reads nothing private.
 *
 * GET /api/desktop/threads: the caller's threads whose agent used the desktop
 * since the runner started, for the sidebar's desktop marks.
 *
 * POST /api/desktop/stream `{ action: 'start' | 'stop', quality?, source?, pick? }`: the
 * Desktop panel starts (and every ~15 s renews) or stops the live stream of
 * the caller's screen, or of one window they pick (desktop-stream.ts). Only when the caller turned on both "Let agents
 * use my desktop" and "Show my screen in the desktop panel". In a sandbox with a
 * desktop (openspec sandbox-desktop-variants) those preferences do not apply: the
 * stream is the sandbox's whole screen, and `threadId` names the thread it is of.
 */
import { STREAM_QUALITIES } from '@funny/shared/stream-quality';
import { Hono } from 'hono';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { checkDesktopAvailability } from '../services/desktop-automation/desktop-availability.js';
import { desktopStream } from '../services/desktop-automation/desktop-stream.js';
import { desktopThreadsOf } from '../services/desktop-automation/desktop-tools.js';
import { isDesktopSandbox } from '../services/desktop-automation/sandbox-desktop.js';
import { getServices } from '../services/service-registry.js';
import type { HonoEnv } from '../types/hono-env.js';

export const desktopRoutes = new Hono<HonoEnv>();

desktopRoutes.get('/availability', async (c) => {
  const result = await checkDesktopAvailability();
  // SAFETY: checkDesktopAvailability never fails (ResultAsync<_, never>).
  const availability = result._unsafeUnwrap();
  if (!availability.available) {
    log.info('Desktop tools unavailable on this runner', {
      namespace: 'desktop-automation',
      reason: availability.reason,
    });
  }
  return c.json(availability);
});

/** The caller's threads whose agent used the desktop (the sidebar's desktop marks). */
desktopRoutes.get('/threads', (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  return c.json({ threadIds: desktopThreadsOf(userId) });
});

const streamBody = z.object({
  action: z.enum(['start', 'stop']),
  /** Whether the panel's browser decodes H.264; false asks for JPEG frames. */
  video: z.boolean().optional(),
  /** Frame rate, size and bitrate; another level restarts a running stream. */
  quality: z.enum(STREAM_QUALITIES).optional(),
  /** The whole screen (default) or one window the user picks on the desktop. */
  source: z.enum(['screen', 'window']).optional(),
  /** Ask the user to pick the window again (with `source: 'window'`). */
  pick: z.boolean().optional(),
  /** With `source: 'window'`: follow the window of the app the agent works on. */
  app: z.string().trim().min(1).max(200).optional(),
  /** In a sandbox: its thread. The server drops the events of any other. */
  threadId: z.string().min(1).max(200).optional(),
});

desktopRoutes.post('/stream', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  const parsed = streamBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  if (parsed.data.action === 'stop') {
    desktopStream.stop(userId, 'Paused from the Desktop panel.');
    return c.json({ state: 'stopped' });
  }
  const { video, quality, source, pick, app, threadId } = parsed.data;
  if (isDesktopSandbox()) {
    return c.json(desktopStream.start(userId, { video, quality, threadId }));
  }
  const profile = await getServices().profile.getProfile(userId);
  if (!profile?.desktopToolsEnabled || profile.desktopFramesEnabled === false) {
    return c.json({ state: 'unavailable', reason: 'disabled-in-preferences' });
  }
  return c.json(desktopStream.start(userId, { video, quality, source, pick, app }));
});
