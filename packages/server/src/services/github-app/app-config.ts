/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * The deployment's GitHub App (sandbox-github-app-tokens). One App per funny
 * server: its private key mints tokens for every repository it is installed
 * on, so it never leaves this server. It comes from the environment
 * (`GITHUB_APP_ID` + `GITHUB_APP_PRIVATE_KEY`, which win) or from the App
 * manifest flow (or an existing App the admin connected with its ID and key),
 * stored in `instance_settings` with the key encrypted.
 */

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { eq } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { instanceSettings } from '../../db/schema.js';
import { decrypt, encrypt } from '../../lib/crypto.js';

const APP_KEY = 'github_app';
const PRIVATE_KEY_KEY = 'github_app_private_key';
const WEBHOOK_SECRET_KEY = 'github_app_webhook_secret';
const CLIENT_SECRET_KEY = 'github_app_client_secret';

export interface GithubAppConfig {
  appId: string;
  /** PEM private key. Server-only: never returned by an API or sent to a runner. */
  privateKey: string;
  /** App slug (for install links), when known. */
  slug: string | null;
  /** Account or organization that owns the App, when known. */
  owner: string | null;
  /** Webhook signing secret, when configured (`GITHUB_APP_WEBHOOK_SECRET` wins). */
  webhookSecret?: string | null;
  /** The App's OAuth client: with both, users connect their own account through the App. */
  clientId?: string | null;
  /** Server-only, like the private key: never returned by an API, logged or sent to a runner. */
  clientSecret?: string | null;
  /** The funny address the App was created from, when funny created it. */
  origin?: string | null;
  source: 'environment' | 'database';
}

/** What the manifest conversion returns and the database keeps (key and secrets encrypted). */
export interface StoredGithubApp {
  appId: string;
  slug: string;
  owner: string;
  privateKey: string;
  webhookSecret?: string;
  clientId?: string;
  clientSecret?: string;
  origin?: string;
}

/** Key/value storage for instance settings (the `instance_settings` table in production). */
export interface SettingsStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const storedAppSchema = z.object({
  appId: z.string().min(1),
  slug: z.string().min(1),
  owner: z.string().min(1),
  // Absent on an App stored before user connections existed.
  clientId: z.string().min(1).optional(),
  origin: z.string().min(1).optional(),
});

/** Platforms that store one-line variables keep the PEM's newlines as `\n`. */
export function normalizePem(raw: string): string {
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

export function looksLikePem(value: string): boolean {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END [A-Z ]*PRIVATE KEY-----/.test(value);
}

/** A variable's value, or null when it is unset or blank. */
const trimmed = (value: string | undefined): string | null => value?.trim() || null;

const decrypted = (value: string | null): string | null => (value ? decrypt(value) : null);

/** The App from the environment, or null when it is not set. Malformed values are an error. */
function fromEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): GithubAppConfig | null | Error {
  const appId = trimmed(env.GITHUB_APP_ID);
  const rawKey = env.GITHUB_APP_PRIVATE_KEY;
  if (!appId && !rawKey) return null;
  if (!appId || !rawKey) {
    return new Error('GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY must be set together');
  }
  if (!/^\d+$/.test(appId)) return new Error('GITHUB_APP_ID must be the numeric App ID');
  const privateKey = normalizePem(rawKey).trim();
  if (!looksLikePem(privateKey))
    return new Error('GITHUB_APP_PRIVATE_KEY is not a PEM private key');
  const clientId = trimmed(env.GITHUB_APP_CLIENT_ID);
  const clientSecret = trimmed(env.GITHUB_APP_CLIENT_SECRET);
  if (!clientId !== !clientSecret) {
    return new Error('GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET must be set together');
  }
  return {
    appId,
    privateKey,
    slug: trimmed(env.GITHUB_APP_SLUG),
    owner: null,
    webhookSecret: trimmed(env.GITHUB_APP_WEBHOOK_SECRET),
    clientId,
    clientSecret,
    source: 'environment',
  };
}

async function fromDatabase(
  env: Readonly<Record<string, string | undefined>>,
  store: SettingsStore,
): Promise<GithubAppConfig | null> {
  const [rawApp, encryptedKey, encryptedWebhook, encryptedClientSecret] = await Promise.all([
    store.get(APP_KEY),
    store.get(PRIVATE_KEY_KEY),
    store.get(WEBHOOK_SECRET_KEY),
    store.get(CLIENT_SECRET_KEY),
  ]);
  if (!rawApp || !encryptedKey) return null;
  const app = parseStoredJson(storedAppSchema, rawApp, 'github app settings');
  const privateKey = decrypt(encryptedKey);
  if (!app.ok || !privateKey) return null;
  return {
    ...app.value,
    privateKey,
    webhookSecret: trimmed(env.GITHUB_APP_WEBHOOK_SECRET) ?? decrypted(encryptedWebhook),
    clientId: app.value.clientId ?? null,
    clientSecret: decrypted(encryptedClientSecret),
    source: 'database',
  };
}

/** The deployment's App: environment first, then the stored one; null when none is configured. */
export function loadGithubAppConfig(
  env: Readonly<Record<string, string | undefined>>,
  store: SettingsStore,
): ResultAsync<GithubAppConfig | null, string> {
  const environment = fromEnvironment(env);
  if (environment instanceof Error) {
    return ResultAsync.fromPromise(Promise.reject(environment), errorMessage);
  }
  if (environment) return ResultAsync.fromSafePromise(Promise.resolve(environment));
  return ResultAsync.fromPromise(fromDatabase(env, store), errorMessage);
}

/** Load only the webhook signing secret (`GITHUB_APP_WEBHOOK_SECRET` wins over stored). */
export async function loadGithubAppWebhookSecret(
  env: Readonly<Record<string, string | undefined>>,
  store: SettingsStore,
): Promise<string | null> {
  const envSecret = env.GITHUB_APP_WEBHOOK_SECRET?.trim();
  if (envSecret) return envSecret;
  const encrypted = await store.get(WEBHOOK_SECRET_KEY);
  return encrypted ? decrypt(encrypted) : null;
}

/** The App whose users can connect their own account: its OAuth client is known. */
export type ConnectableGithubApp = GithubAppConfig & { clientId: string; clientSecret: string };

export function canConnectUsers(app: GithubAppConfig): app is ConnectableGithubApp {
  return Boolean(app.clientId && app.clientSecret);
}

/**
 * Store the App the manifest flow created or the admin connected; its key and
 * secrets are encrypted at rest. A secret that is not given is kept when the
 * App is the one already stored, and dropped when it is another App's.
 */
export function saveGithubApp(
  store: SettingsStore,
  app: StoredGithubApp,
): ResultAsync<void, string> {
  const { appId, slug, owner, clientId, origin } = app;
  const write = async () => {
    const previous = await store.get(APP_KEY);
    const stored = previous
      ? parseStoredJson(storedAppSchema, previous, 'github app settings')
      : null;
    const same = stored?.ok && stored.value.appId === appId ? stored.value : null;
    const saveSecret = async (key: string, secret: string | undefined) => {
      if (secret) await store.set(key, encrypt(secret));
      else if (!same) await store.delete(key);
    };
    await Promise.all([
      store.set(
        APP_KEY,
        JSON.stringify({
          appId,
          slug,
          owner,
          clientId: clientId ?? same?.clientId,
          origin: origin ?? same?.origin,
        }),
      ),
      store.set(PRIVATE_KEY_KEY, encrypt(app.privateKey)),
      saveSecret(WEBHOOK_SECRET_KEY, app.webhookSecret),
      saveSecret(CLIENT_SECRET_KEY, app.clientSecret),
    ]);
  };
  return ResultAsync.fromPromise(write(), errorMessage);
}

/** Forget the stored App (the environment one, if any, is unaffected). */
export function deleteGithubApp(store: SettingsStore): ResultAsync<void, string> {
  return ResultAsync.fromPromise(
    Promise.all([
      store.delete(APP_KEY),
      store.delete(PRIVATE_KEY_KEY),
      store.delete(WEBHOOK_SECRET_KEY),
      store.delete(CLIENT_SECRET_KEY),
    ]).then(() => undefined),
    errorMessage,
  );
}

/** `instance_settings` as a `SettingsStore`. */
export const sqlSettingsStore: SettingsStore = {
  async get(key) {
    const [row] = await db
      .select({ value: instanceSettings.value })
      .from(instanceSettings)
      .where(eq(instanceSettings.key, key));
    return row?.value ?? null;
  },
  async set(key, value) {
    const updatedAt = new Date().toISOString();
    await db
      .insert(instanceSettings)
      .values({ key, value, updatedAt })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value, updatedAt } });
  },
  async delete(key) {
    await db.delete(instanceSettings).where(eq(instanceSettings.key, key));
  },
};
