/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * The trips to GitHub this server started (openspec
 * github-app-one-click-connect, D2): creating the App, installing it, and a
 * user authorizing it. GitHub carries only a random `state`; who started the
 * trip, where they return and the PKCE verifier stay here, encrypted, for ten
 * minutes, and are handed out once.
 */

import { randomBytes } from 'node:crypto';

import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq, like, lt } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { instanceSettings } from '../../db/schema.js';
import { decrypt, encrypt } from '../../lib/crypto.js';

/** Where a user ends when a trip does not say: the page about their GitHub connection. */
export const GITHUB_SETTINGS_PATH = '/preferences/github-app';
/** The page GitHub returns a user to after installing or authorizing the App. */
export const CONNECT_CALLBACK_PATH = '/github/callback';

const TRIP_TTL_MS = 10 * 60 * 1000;
const KEY_PREFIX = 'github_trip:';
const MAX_PATH = 500;

const tripSchema = z.object({
  kind: z.enum(['create-app', 'install', 'authorize']),
  userId: z.string(),
  /** The funny address the user came from; GitHub returns them there. */
  origin: z.string(),
  /** The page of this funny they return to. */
  returnTo: z.string(),
  projectId: z.string().nullable(),
  /** `authorize`: the PKCE verifier of the code GitHub sends back. */
  verifier: z.string().optional(),
  /** Set once the user was sent to install the App, so a trip never sends them twice. */
  installed: z.boolean().optional(),
});

export type Trip = z.output<typeof tripSchema>;

const storedTripSchema = tripSchema.extend({ expiresAt: z.number() });

/** Values that can be taken once, by one caller. */
export interface TripStorage {
  put(key: string, value: string): Promise<void>;
  take(key: string): Promise<string | null>;
}

/**
 * A page of this funny, or the GitHub settings page for anything else: a full
 * URL, another host (`//host`, `/\host`) or the callback itself.
 */
export function returnPath(path: string | undefined): string {
  if (!path || path.length > MAX_PATH || !/^\/(?![/\\])[^\\\s]*$/.test(path)) {
    return GITHUB_SETTINGS_PATH;
  }
  const base = 'http://funny.invalid';
  const url = URL.parse(path, base);
  if (!url || url.origin !== base || url.pathname.startsWith(CONNECT_CALLBACK_PATH)) {
    return GITHUB_SETTINGS_PATH;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function createTrips(storage: TripStorage, now: () => number = Date.now) {
  return {
    /** Remember a trip; its `state` for GitHub's URL. */
    async begin(trip: Trip): Promise<string> {
      const state = randomBytes(24).toString('base64url');
      const value = JSON.stringify({ ...trip, expiresAt: now() + TRIP_TTL_MS });
      await storage.put(`${KEY_PREFIX}${state}`, encrypt(value));
      return state;
    },

    /** The trip `state` names, once; null when unknown, used or older than ten minutes. */
    async finish(state: string | undefined): Promise<Trip | null> {
      if (!state || !/^[A-Za-z0-9_-]{16,64}$/.test(state)) return null;
      const taken = await storage.take(`${KEY_PREFIX}${state}`);
      const raw = taken ? decrypt(taken) : null;
      if (!raw) return null;
      const saved = parseStoredJson(storedTripSchema, raw, 'github trip');
      return saved.ok && saved.value.expiresAt >= now() ? saved.value : null;
    },
  };
}

export type Trips = ReturnType<typeof createTrips>;

/** `instance_settings` as a `TripStorage`; each write drops the abandoned trips. */
const sqlTripStorage: TripStorage = {
  async put(key, value) {
    const at = Date.now();
    await db
      .delete(instanceSettings)
      .where(
        and(
          like(instanceSettings.key, `${KEY_PREFIX}%`),
          lt(instanceSettings.updatedAt, new Date(at - TRIP_TTL_MS).toISOString()),
        ),
      );
    await db.insert(instanceSettings).values({ key, value, updatedAt: new Date(at).toISOString() });
  },
  async take(key) {
    const [row] = await db
      .delete(instanceSettings)
      .where(eq(instanceSettings.key, key))
      .returning({ value: instanceSettings.value });
    return row?.value ?? null;
  },
};

export const githubTrips = createTrips(sqlTripStorage);
