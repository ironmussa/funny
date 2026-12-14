/**
 * Embedded browser host: connects Playwright over CDP to the funny Electron
 * desktop app's loopback token-protected relay (`packages/desktop/src/relay/`).
 *
 * Implements the same `BrowserHostLike` seam as headless `BrowserHost`, so
 * `browser-tools.ts`, `BrowserSessionManager`, and `ChromeSession` work
 * identically on both hosts.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { BrowserSessionHostKind } from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import { ResultAsync } from 'neverthrow';
import type { Browser } from 'playwright';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { targetIdOf, type BrowserProfileKind, type BrowserTab } from './browser-host.js';

const NS = 'embedded-browser-host';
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

export interface BrowserHostLike {
  readonly kind: BrowserSessionHostKind;
  readonly desktopInstanceId?: string;
  readonly browser: Browser;
  readonly port: number;
  readonly alive: boolean;
  pageWebSocketUrl(targetId: string): string | undefined;
  newTab(profile: BrowserProfileKind): ResultAsync<BrowserTab, Error>;
  closeTab(tab: BrowserTab): Promise<void>;
  clearProfile?(): Promise<void>;
  shutdown(): Promise<void>;
}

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

function isEmbeddedBrowserDisabledInSettings(dataDir: string): boolean {
  const settingsPath = join(dataDir, DESKTOP_SETTINGS_FILENAME);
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

function readCandidateTarget(env: NodeJS.ProcessEnv, dataDir: string): DesktopRelayTarget | null {
  const envEndpoint = env.FUNNY_DESKTOP_RELAY?.trim();
  const envInstance = env.FUNNY_DESKTOP_INSTANCE?.trim();
  if (envEndpoint && envInstance) {
    try {
      const parsed = new URL(envEndpoint);
      if (parsed.hostname === '127.0.0.1' && parsed.port) {
        return {
          endpoint: envEndpoint.replace(/\/+$/, ''),
          port: Number.parseInt(parsed.port, 10),
          instanceId: envInstance,
        };
      }
    } catch {
      return null;
    }
  }

  const descriptorPath = join(dataDir, RELAY_DESCRIPTOR_FILENAME);
  if (!existsSync(descriptorPath)) return null;
  try {
    const parsed = parseStoredJson(
      relayDescriptorSchema,
      readFileSync(descriptorPath, 'utf8'),
      'desktop relay descriptor',
    );
    if (!parsed.ok) return null;
    return {
      endpoint: parsed.value.endpoint.replace(/\/+$/, ''),
      port: parsed.value.port,
      instanceId: parsed.value.instanceId,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve a live, healthy local Electron desktop relay if available and enabled.
 * Returns `null` on sandbox runners, when disabled, when no descriptor/env is
 * present, or when the health probe fails (triggering headless Chromium fallback).
 */
export async function resolveDesktopRelayConfig(
  opts: ResolveDesktopRelayOptions = {},
): Promise<DesktopRelayTarget | null> {
  const env = opts.env ?? process.env;
  const dataDir = opts.dataDir ?? DATA_DIR;
  const fetchImpl = opts.fetchImpl ?? fetch;

  if (isSandboxRunner(env) || env.FUNNY_EMBEDDED_BROWSER === '0') {
    return null;
  }
  if (isEmbeddedBrowserDisabledInSettings(dataDir)) {
    return null;
  }

  const candidate = readCandidateTarget(env, dataDir);
  if (!candidate) return null;

  try {
    const res = await fetchImpl(`${candidate.endpoint}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = healthResponseSchema.safeParse(await res.json());
    if (!body.success) return null;
    return {
      endpoint: candidate.endpoint,
      port: candidate.port,
      instanceId: body.data.instanceId,
    };
  } catch {
    return null;
  }
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

export interface EmbeddedBrowserHostOptions {
  endpoint: string;
  port: number;
  instanceId: string;
  onExit: (detail: string) => void;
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

export class EmbeddedBrowserHost implements BrowserHostLike {
  readonly kind = 'embedded' as const;
  readonly desktopInstanceId: string;
  readonly browser: Browser;
  readonly port: number;
  private readonly endpoint: string;
  private connected = true;

  private constructor(browser: Browser, opts: EmbeddedBrowserHostOptions) {
    this.browser = browser;
    this.port = opts.port;
    this.endpoint = opts.endpoint.replace(/\/+$/, '');
    this.desktopInstanceId = opts.instanceId;

    browser.on('disconnected', () => {
      if (!this.connected) return;
      this.connected = false;
      log.info('Embedded desktop browser relay disconnected', {
        namespace: NS,
        instanceId: this.desktopInstanceId,
      });
      opts.onExit('Desktop app disconnected');
    });
  }

  static connect(opts: EmbeddedBrowserHostOptions): ResultAsync<EmbeddedBrowserHost, Error> {
    return ResultAsync.fromPromise(
      (async () => {
        const { chromium } = await import('playwright');
        const browser = await chromium.connectOverCDP(opts.endpoint);
        log.info('Connected to embedded desktop browser relay', {
          namespace: NS,
          port: opts.port,
          instanceId: opts.instanceId,
        });
        return new EmbeddedBrowserHost(browser, opts);
      })(),
      toError,
    );
  }

  get alive(): boolean {
    return this.connected && this.browser.isConnected();
  }

  pageWebSocketUrl(targetId: string): string {
    return `${this.endpoint.replace('http://', 'ws://')}/devtools/page/${targetId}`;
  }

  newTab(profile: BrowserProfileKind): ResultAsync<BrowserTab, Error> {
    return ResultAsync.fromPromise(
      (async () => {
        const ephemeralContext =
          profile === 'ephemeral' ? await this.browser.newContext({ viewport: null }) : null;
        const context = ephemeralContext ?? this.browser.contexts()[0];
        if (!context) {
          throw new Error('browser-unavailable: no default browser context on desktop relay');
        }
        // In the embedded browser, every session opens a plain tab in the hosting window.
        const page = await context.newPage();
        return { page, targetId: await targetIdOf(context, page), ephemeralContext };
      })(),
      toError,
    );
  }

  async closeTab(tab: BrowserTab): Promise<void> {
    await tab.page.close().catch(() => {});
    if (tab.ephemeralContext) {
      await tab.ephemeralContext.close().catch(() => {});
    }
  }

  async clearProfile(): Promise<void> {
    await fetch(`${this.endpoint}/clear-profile`, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {});
  }

  async shutdown(): Promise<void> {
    this.connected = false;
    // Disconnect Playwright from the relay without closing the desktop app.
    await this.browser.close().catch(() => {});
  }
}
