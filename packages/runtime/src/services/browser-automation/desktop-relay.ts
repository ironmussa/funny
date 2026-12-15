/**
 * The funny desktop app's browser relay, as this runner finds it: the loopback,
 * token-protected CDP relay of `packages/desktop/src/relay/`, announced by
 * `FUNNY_DESKTOP_RELAY` or the descriptor the app writes in the runner's data
 * directory, and checked with its health endpoint. The agent-browser engine
 * opens embedded sessions through it (`browser-engine/agent-browser-embedded.ts`).
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';

const HEALTH_TIMEOUT_MS = 1_500;
const RELAY_DESCRIPTOR_FILENAME = 'desktop-relay.json';
const DESKTOP_SETTINGS_FILENAME = 'desktop-settings.json';

const relayDescriptorSchema = z.object({
  version: z.literal(1),
  instanceId: z.string().min(1),
  pid: z.number().int().positive(),
  endpoint: z.string().url(),
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32),
});

const desktopSettingsSchema = z
  .object({
    embeddedBrowserEnabled: z.boolean().optional(),
  })
  .passthrough();

const healthResponseSchema = z.object({
  ok: z.literal(true),
  instanceId: z.string().min(1),
});

export interface DesktopRelayTarget {
  endpoint: string;
  port: number;
  instanceId: string;
}

export interface ResolveDesktopRelayOptions {
  env?: NodeJS.ProcessEnv;
  dataDir?: string;
  fetchImpl?: typeof fetch;
}

function isSandboxRunner(env: NodeJS.ProcessEnv): boolean {
  return (
    env.FUNNY_SANDBOX === '1' || env.FUNNY_RUNNER_SANDBOX === '1' || env.FUNNY_SANDBOX_MODE === '1'
  );
}

function isEmbeddedBrowserDisabledInSettings(settingsPath: string): boolean {
  if (!existsSync(settingsPath)) return false;
  try {
    const parsed = parseStoredJson(
      desktopSettingsSchema,
      readFileSync(settingsPath, 'utf8'),
      'desktop settings',
    );
    return parsed.ok && parsed.value.embeddedBrowserEnabled === false;
  } catch {
    return false;
  }
}

type CandidateLookup = { candidate: DesktopRelayTarget } | { candidate: null; reason: string };

function readCandidateTarget(env: NodeJS.ProcessEnv, dataDir: string): CandidateLookup {
  const envEndpoint = env.FUNNY_DESKTOP_RELAY?.trim();
  const envInstance = env.FUNNY_DESKTOP_INSTANCE?.trim();
  if (envEndpoint && envInstance) {
    try {
      const parsed = new URL(envEndpoint);
      if (parsed.hostname === '127.0.0.1' && parsed.port) {
        return {
          candidate: {
            endpoint: envEndpoint.replace(/\/+$/, ''),
            port: Number.parseInt(parsed.port, 10),
            instanceId: envInstance,
          },
        };
      }
    } catch {
      /* reported below */
    }
    return {
      candidate: null,
      reason: 'FUNNY_DESKTOP_RELAY is not a 127.0.0.1 URL with a port',
    };
  }

  const descriptorPath = join(dataDir, RELAY_DESCRIPTOR_FILENAME);
  if (!existsSync(descriptorPath)) {
    return {
      candidate: null,
      reason:
        `the desktop app is not running for this runner: FUNNY_DESKTOP_RELAY is not set and ` +
        `${descriptorPath} does not exist (the desktop app writes it in its data directory, ` +
        `which must be the runner's, ${dataDir})`,
    };
  }
  try {
    const parsed = parseStoredJson(
      relayDescriptorSchema,
      readFileSync(descriptorPath, 'utf8'),
      'desktop relay descriptor',
    );
    if (parsed.ok) {
      return {
        candidate: {
          endpoint: parsed.value.endpoint.replace(/\/+$/, ''),
          port: parsed.value.port,
          instanceId: parsed.value.instanceId,
        },
      };
    }
  } catch {
    /* reported below */
  }
  return { candidate: null, reason: `${descriptorPath} is not a valid desktop relay descriptor` };
}

/**
 * A usable desktop relay, or why the runner will use headless Chromium
 * instead (`reason` is shown to the agent and the user).
 */
export type DesktopRelayProbe = { target: DesktopRelayTarget } | { target: null; reason: string };

/** Why the relay's health probe failed, in words. */
function healthFailure(cause: unknown): string {
  if (cause instanceof Error && cause.name === 'TimeoutError') {
    return `no answer within ${HEALTH_TIMEOUT_MS} ms`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Find a live, healthy local Electron desktop relay if available and enabled.
 * Without one, says why (sandbox runner, turned off, no descriptor, desktop
 * app not answering), so the headless Chromium fallback is never silent.
 */
export async function probeDesktopRelay(
  opts: ResolveDesktopRelayOptions = {},
): Promise<DesktopRelayProbe> {
  const env = opts.env ?? process.env;
  const dataDir = opts.dataDir ?? DATA_DIR;
  const fetchImpl = opts.fetchImpl ?? fetch;

  if (isSandboxRunner(env)) {
    return { target: null, reason: 'this runner is a sandbox, which has no desktop app' };
  }
  if (env.FUNNY_EMBEDDED_BROWSER === '0') {
    return { target: null, reason: 'FUNNY_EMBEDDED_BROWSER=0 is set on the runner' };
  }
  const settingsPath = join(dataDir, DESKTOP_SETTINGS_FILENAME);
  if (isEmbeddedBrowserDisabledInSettings(settingsPath)) {
    return {
      target: null,
      reason: `the embedded browser is turned off in the desktop app settings (${settingsPath})`,
    };
  }

  const lookup = readCandidateTarget(env, dataDir);
  if (!lookup.candidate) return { target: null, reason: lookup.reason };
  const candidate = lookup.candidate;
  const unreachable = (detail: string): DesktopRelayProbe => ({
    target: null,
    reason: `the desktop app's relay at 127.0.0.1:${candidate.port} did not answer (${detail}); the desktop app is probably closed`,
  });

  try {
    const res = await fetchImpl(`${candidate.endpoint}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!res.ok) return unreachable(`HTTP ${res.status}`);
    const body = healthResponseSchema.safeParse(await res.json());
    if (!body.success) return unreachable('unexpected health response');
    return {
      target: {
        endpoint: candidate.endpoint,
        port: candidate.port,
        instanceId: body.data.instanceId,
      },
    };
  } catch (cause) {
    return unreachable(healthFailure(cause));
  }
}

/**
 * The relay endpoint of one funny user's profile on the desktop app: each user
 * gets their own persistent profile and sees only their own tabs. The key is a
 * digest of the user id, so the path holds no raw id and always matches the
 * relay's key pattern.
 */
export function embeddedProfileEndpoint(endpoint: string, userId: string): string {
  return `${endpoint.replace(/\/+$/, '')}/profile/${userProfileKey(userId)}`;
}

/**
 * A funny user's key on this runner's browser surfaces (embedded profile,
 * downloads folder): a digest of the user id, so no path holds the raw id.
 */
export function userProfileKey(userId: string): string {
  return createHash('sha256').update(userId).digest('hex').slice(0, 32);
}
