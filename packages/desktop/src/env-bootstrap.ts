import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TEAM_ENV_KEYS = new Set(['TEAM_SERVER_URL', 'RUNNER_INVITE_TOKEN', 'RUNNER_AUTH_SECRET']);

/**
 * Parse a simple `.env` file (matching `bin/funny.js`).
 */
export function parseEnvFile(content: string): NodeJS.ProcessEnv {
  const vars: NodeJS.ProcessEnv = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

/**
 * Load saved env vars from `<dataDir>/.env`, ignoring team connection keys
 * and letting `baseEnv` take precedence.
 */
export function loadSavedEnv(
  dataDir: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...baseEnv };
  const envFile = join(dataDir, '.env');
  if (!existsSync(envFile)) return result;

  try {
    const vars = parseEnvFile(readFileSync(envFile, 'utf8'));
    for (const [key, value] of Object.entries(vars)) {
      if (TEAM_ENV_KEYS.has(key) || value === undefined) continue;
      if (!result[key]) {
        result[key] = value;
      }
    }
  } catch {
    // Non-fatal: corrupted or unreadable .env falls back to baseEnv.
  }

  return result;
}

/**
 * Load or create `<dataDir>/runner-auth-secret` (mode 0600), matching `bin/funny.js`
 * so the desktop app and CLI share the same local runner secret.
 */
export function loadOrCreateRunnerAuthSecret(dataDir: string): string {
  const secretFile = join(dataDir, 'runner-auth-secret');
  if (existsSync(secretFile)) {
    const existing = readFileSync(secretFile, 'utf8').trim();
    if (existing) return existing;
  }

  const secret = randomBytes(32).toString('hex');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(secretFile, secret, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(secretFile, 0o600);
  } catch {
    // Windows ignores POSIX permissions.
  }
  return secret;
}

export interface BootstrappedEnv {
  serverEnv: NodeJS.ProcessEnv;
  runnerEnv: NodeJS.ProcessEnv;
}

export function buildDesktopChildEnvs(opts: {
  dataDir: string;
  port: number;
  host?: string;
  baseEnv?: NodeJS.ProcessEnv;
  extraRunnerEnv?: NodeJS.ProcessEnv;
}): BootstrappedEnv {
  const host = opts.host ?? '127.0.0.1';
  const base = loadSavedEnv(opts.dataDir, opts.baseEnv);
  const runnerAuthSecret = base.RUNNER_AUTH_SECRET || loadOrCreateRunnerAuthSecret(opts.dataDir);
  const loopbackUsername = base.FUNNY_LOOPBACK_RUNNER_USERNAME || base.ADMIN_USERNAME || 'admin';
  const serverUrl = `http://${host}:${opts.port}`;

  const serverEnv = {
    ...base,
    FUNNY_STANDALONE_ROLE: 'server',
    HOST: host,
    PORT: String(opts.port),
    RUNNER_AUTH_SECRET: runnerAuthSecret,
    FUNNY_LOOPBACK_RUNNER_USERNAME: loopbackUsername,
  };

  const runnerEnv = {
    ...base,
    FUNNY_STANDALONE_ROLE: 'runtime',
    TEAM_SERVER_URL: serverUrl,
    RUNNER_AUTH_SECRET: runnerAuthSecret,
    WS_TUNNEL_ONLY: base.WS_TUNNEL_ONLY || 'true',
    FUNNY_LOOPBACK_RUNNER_USERNAME: loopbackUsername,
    ...opts.extraRunnerEnv,
  };

  return { serverEnv, runnerEnv };
}
