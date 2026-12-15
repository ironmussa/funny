import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';

import { z } from 'zod';

import type { DesktopSettings, DesktopSettingsPatch } from './ipc-channels.js';

const SETTINGS_FILENAME = 'desktop-settings.json';
const DEFAULT_LOCAL_SERVER_PORT = 3001;

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  serverMode: 'local',
  remoteServerUrl: null,
  localServerPort: DEFAULT_LOCAL_SERVER_PORT,
  startLocalRunner: true,
  embeddedBrowserEnabled: true,
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const desktopSettingsSchema = z.object({
  serverMode: z.enum(['local', 'remote']).default('local'),
  remoteServerUrl: z.string().nullable().default(null),
  localServerPort: z.number().int().min(1).max(65535).default(DEFAULT_LOCAL_SERVER_PORT),
  startLocalRunner: z.boolean().default(true),
  embeddedBrowserEnabled: z.boolean().default(true),
});

export type UrlValidationResult = { ok: true; origin: string } | { ok: false; error: string };

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Validate a remote server URL according to the desktop-app spec:
 * only `https:` origins, or `http:` on loopback, with no embedded credentials.
 */
export function validateRemoteServerUrl(raw: string): UrlValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Server URL cannot be empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Expected https://host or http://127.0.0.1.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Server URL must not include embedded credentials.' };
  }

  if (parsed.protocol === 'https:') {
    return { ok: true, origin: parsed.origin };
  }

  if (parsed.protocol === 'http:') {
    if (isLoopbackHostname(parsed.hostname)) {
      return { ok: true, origin: parsed.origin };
    }
    return {
      ok: false,
      error: 'Insecure http:// remote server URLs are only allowed on loopback addresses.',
    };
  }

  return {
    ok: false,
    error: `Unsupported URL protocol "${parsed.protocol}". Use https:// or loopback http://.`,
  };
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.FUNNY_DATA_DIR?.trim();
  return override ? override : join(homedir(), '.funny');
}

/** The directories the relay descriptor goes in (the app's first) and why there are two. */
export interface RelayDescriptorDirs {
  dirs: string[];
  warning: string | null;
}

/**
 * Where the CDP relay writes its descriptor. Normally the app's data
 * directory, which is the data directory of the runner it starts. With
 * `FUNNY_DESKTOP_DEV_URL` the app starts no runner: the dev runner reads the
 * descriptor from its own data directory (`FUNNY_RUNNER_DATA_DIR`, by default
 * `~/.funny`), so it goes there too, with a warning when the two differ.
 */
export function relayDescriptorDirs(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): RelayDescriptorDirs {
  if (!env.FUNNY_DESKTOP_DEV_URL?.trim()) return { dirs: [dataDir], warning: null };
  const runnerDir = env.FUNNY_RUNNER_DATA_DIR?.trim() || join(home, '.funny');
  if (resolvePath(runnerDir) === resolvePath(dataDir)) return { dirs: [dataDir], warning: null };
  return {
    dirs: [dataDir, runnerDir],
    warning:
      `dev mode: the app's data directory (${dataDir}) is not the runner's (${runnerDir}). ` +
      `The browser relay descriptor is written in both, so the runner's agents use this app's ` +
      `browser panel. Set FUNNY_RUNNER_DATA_DIR if the runner uses another data directory.`,
  };
}

export function resolveSettingsPath(dataDir: string): string {
  return join(dataDir, SETTINGS_FILENAME);
}

export function loadDesktopSettings(dataDir: string): DesktopSettings {
  const filePath = resolveSettingsPath(dataDir);
  if (!existsSync(filePath)) {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }

  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = desktopSettingsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return { ...DEFAULT_DESKTOP_SETTINGS };
    }

    const data = parsed.data;
    if (data.remoteServerUrl !== null) {
      const checked = validateRemoteServerUrl(data.remoteServerUrl);
      if (!checked.ok) {
        return { ...data, serverMode: 'local', remoteServerUrl: null };
      }
      return { ...data, remoteServerUrl: checked.origin };
    }

    if (data.serverMode === 'remote') {
      return { ...data, serverMode: 'local' };
    }

    return data;
  } catch {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }
}

function resolveNextRemoteUrl(
  currentUrl: string | null,
  patchUrl: string | null | undefined,
): { ok: true; url: string | null } | { ok: false; error: string } {
  if (patchUrl === undefined) {
    return { ok: true, url: currentUrl };
  }
  if (patchUrl === null || patchUrl.trim() === '') {
    return { ok: true, url: null };
  }
  const checked = validateRemoteServerUrl(patchUrl);
  return checked.ok ? { ok: true, url: checked.origin } : checked;
}

function mergeDesktopSettings(
  current: DesktopSettings,
  patch: DesktopSettingsPatch,
): { ok: true; settings: DesktopSettings } | { ok: false; error: string } {
  const remoteResult = resolveNextRemoteUrl(current.remoteServerUrl, patch.remoteServerUrl);
  if (!remoteResult.ok) {
    return remoteResult;
  }

  const nextMode = patch.serverMode ?? current.serverMode;
  if (nextMode === 'remote' && !remoteResult.url) {
    return { ok: false, error: 'A valid remote server URL is required for remote mode.' };
  }

  const nextPort = patch.localServerPort ?? current.localServerPort;
  if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
    return { ok: false, error: 'Local server port must be an integer between 1 and 65535.' };
  }

  return {
    ok: true,
    settings: {
      serverMode: nextMode,
      remoteServerUrl: remoteResult.url,
      localServerPort: nextPort,
      startLocalRunner: patch.startLocalRunner ?? current.startLocalRunner,
      embeddedBrowserEnabled: patch.embeddedBrowserEnabled ?? current.embeddedBrowserEnabled,
    },
  };
}

export function saveDesktopSettings(
  dataDir: string,
  patch: DesktopSettingsPatch,
): { ok: true; settings: DesktopSettings } | { ok: false; error: string } {
  const current = loadDesktopSettings(dataDir);
  const merged = mergeDesktopSettings(current, patch);
  if (!merged.ok) {
    return merged;
  }

  mkdirSync(dataDir, { recursive: true });
  const filePath = resolveSettingsPath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(merged.settings, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, filePath);
  return merged;
}

export function resolveTargetOrigin(settings: DesktopSettings): string {
  if (settings.serverMode === 'remote' && settings.remoteServerUrl) {
    return settings.remoteServerUrl;
  }
  return `http://127.0.0.1:${settings.localServerPort}`;
}
