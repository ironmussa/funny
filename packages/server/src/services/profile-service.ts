/**
 * User profile service for the central server.
 * Manages git identity and encrypted provider API keys.
 *
 * All provider keys (GitHub, OpenAI, AssemblyAI, etc.) are stored in a
 * single JSON column `provider_keys` as Record<string, encrypted_string>.
 * Each value is individually encrypted with AES-256-GCM.
 */

import type { UserProfile } from '@funny/shared';
import {
  storedAgentThreadModelsSchema,
  type AgentThreadModel,
} from '@funny/shared/contracts/agent-thread-models';
import {
  resolveAutoModelLevels,
  storedAutoModelLevelsSchema,
  type AutoModelLevelChanges,
  type AutoModelLevels,
} from '@funny/shared/contracts/auto-model';
import {
  DEFAULT_DEVICE_MAX_EMULATORS,
  DEFAULT_THREAD_RECAP_MIN_ABSENCE_MINUTES,
  UtilityModelSetting,
} from '@funny/shared/contracts/profile';
import {
  DEFAULT_THREAD_MESSAGE_LIMITS,
  threadMessageLimitChangesSchema,
  type ThreadMessageLimitChanges,
  type ThreadMessageLimits,
} from '@funny/shared/contracts/thread-messages';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq, isNull } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { db } from '../db/index.js';
import { userProfiles } from '../db/schema.js';
import { encrypt, decrypt, isLegacyCiphertext, reencrypt } from '../lib/crypto.js';
import { hashToken, readStoredToken, storeToken } from '../lib/stored-token.js';
import { isActiveAccount } from './account-state.js';

// ── Helpers ──────────────────────────────────────────────────

const providerKeysSchema = z.record(z.string(), z.string());
const builtinProvidersSchema = z.array(z.string());

/** Parse the provider_keys JSON column, returning {} on null/empty. */
function parseProviderKeys(raw: string | null): Record<string, string> {
  if (!raw) return {};
  const parsed = parseStoredJson(providerKeysSchema, raw, 'user_profiles.provider_keys');
  return parsed.ok ? parsed.value : {};
}

/**
 * Parse the utility_model JSON column. A value the schema refuses (a provider
 * that no longer exists, a hand-edited row) reads as null, the default model.
 */
function parseUtilityModel(raw: string | null): UtilityModelSetting | null {
  if (!raw) return null;
  const parsed = parseStoredJson(UtilityModelSetting, raw, 'user_profiles.utility_model');
  return parsed.ok ? parsed.value : null;
}

/** The utility_model column value for a setting; null clears it. */
function serializeUtilityModel(setting: UtilityModelSetting | null): string | null {
  return setting ? JSON.stringify(setting) : null;
}

/** The limits a user changed. A value the schema refuses reads as none changed. */
function parseThreadMessageLimits(raw: string | null): ThreadMessageLimitChanges {
  if (!raw) return {};
  const label = 'user_profiles.thread_message_limits';
  const parsed = parseStoredJson(threadMessageLimitChangesSchema, raw, label);
  return parsed.ok ? parsed.value : {};
}

async function changedThreadMessageLimits(userId: string): Promise<ThreadMessageLimitChanges> {
  const rows = await db
    .select({ limits: userProfiles.threadMessageLimits })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  return parseThreadMessageLimits(rows[0]?.limits ?? null);
}

/** The limits on the messages a user's threads send each other. */
export async function getThreadMessageLimits(userId: string): Promise<ThreadMessageLimits> {
  return { ...DEFAULT_THREAD_MESSAGE_LIMITS, ...(await changedThreadMessageLimits(userId)) };
}

/** The models a user's agents may start a thread on; null when never chosen or not readable. */
function parseAgentThreadModels(raw: string | null): AgentThreadModel[] | null {
  if (!raw) return null;
  const label = 'user_profiles.agent_thread_models';
  const parsed = parseStoredJson(storedAgentThreadModelsSchema, raw, label);
  return parsed.ok ? parsed.value : null;
}

/** What the user chose for `agentThreadModels`, or null. */
export async function getAgentThreadModels(userId: string): Promise<AgentThreadModel[] | null> {
  const rows = await db
    .select({ models: userProfiles.agentThreadModels })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  return parseAgentThreadModels(rows[0]?.models ?? null);
}

/** The levels a user changed. A value the schema refuses reads as none changed. */
function parseAutoModelLevels(raw: string | null): AutoModelLevelChanges {
  if (!raw) return {};
  const parsed = parseStoredJson(
    storedAutoModelLevelsSchema,
    raw,
    'user_profiles.auto_model_levels',
  );
  return parsed.ok ? parsed.value : {};
}

async function storedAutoModelLevels(userId: string): Promise<string | null> {
  const rows = await db
    .select({ levels: userProfiles.autoModelLevels })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  return rows[0]?.levels ?? null;
}

/**
 * Save the levels that change on a stored profile. Written only over what was
 * read, so two saves at once (another tab) both keep their level.
 */
async function saveAutoModelLevels(userId: string, changes: AutoModelLevelChanges): Promise<void> {
  const { autoModelLevels: column } = userProfiles;
  for (let attempt = 0; attempt < 10; attempt++) {
    const raw = await storedAutoModelLevels(userId);
    const merged = JSON.stringify({ ...parseAutoModelLevels(raw), ...changes });
    const unchanged = raw === null ? isNull(column) : eq(column, raw);
    const saved = await db
      .update(userProfiles)
      .set({ autoModelLevels: merged })
      .where(and(eq(userProfiles.userId, userId), unchanged))
      .returning({ userId: userProfiles.userId });
    if (saved.length > 0) return;
  }
  throw new Error('The models of Auto are being changed elsewhere. Try again.');
}

/** The model each level of the automatic model runs on, for this user's threads. */
export async function getAutoModelLevels(userId: string): Promise<AutoModelLevels> {
  return resolveAutoModelLevels(parseAutoModelLevels(await storedAutoModelLevels(userId)));
}

/** Provider key id → whether the user saved one. */
interface ProviderKeyPresence {
  [id: string]: boolean;
}

/** Build the providerKeys presence map (id → boolean) for the API response. */
function buildPresenceMap(raw: string | null): ProviderKeyPresence {
  const keys = parseProviderKeys(raw);
  const map: ProviderKeyPresence = {};
  for (const k of Object.keys(keys)) {
    map[k] = true;
  }
  return map;
}

// ── Provider Key API ─────────────────────────────────────────

/** Get a single provider key by ID, decrypted. */
export async function getProviderKey(userId: string, provider: string): Promise<string | null> {
  const rows = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  const row = rows[0];
  if (!row) return null;

  const keys = parseProviderKeys(row.providerKeys);
  const encrypted = keys[provider];
  if (!encrypted) return null;

  // Security L3: lazily migrate legacy 3-part ciphertexts to v1 the first
  // time we read them. After every active row has been touched, the legacy
  // parse branch in `crypto.ts` can be safely removed.
  if (isLegacyCiphertext(encrypted)) {
    const upgraded = reencrypt(encrypted);
    if (upgraded) {
      keys[provider] = upgraded;
      await db
        .update(userProfiles)
        .set({
          providerKeys: JSON.stringify(keys),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(userProfiles.userId, userId));
      return decrypt(upgraded);
    }
  }

  return decrypt(encrypted);
}

/** Set (or clear) a provider key. */
async function setProviderKey(
  userId: string,
  provider: string,
  value: string | null,
): Promise<void> {
  const rows = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  const row = rows[0];
  const now = new Date().toISOString();

  const existing = parseProviderKeys(row?.providerKeys ?? null);

  if (value) {
    existing[provider] = encrypt(value);
  } else {
    delete existing[provider];
  }

  const providerKeysJson = JSON.stringify(existing);

  if (row) {
    await db
      .update(userProfiles)
      .set({ providerKeys: providerKeysJson, updatedAt: now })
      .where(eq(userProfiles.userId, userId));
  } else {
    await db.insert(userProfiles).values({
      id: nanoid(),
      userId,
      providerKeys: providerKeysJson,
      setupCompleted: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
}

// ── Profile CRUD ─────────────────────────────────────────────

export async function getProfile(userId: string): Promise<UserProfile | null> {
  const rows = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  if (!rows[0]) return null;
  const r = rows[0];

  const providerKeys = buildPresenceMap(r.providerKeys);

  return {
    id: r.id,
    userId: r.userId,
    gitName: r.gitName,
    gitEmail: r.gitEmail,
    providerKeys,
    hasGithubToken: !!providerKeys.github,
    hasAssemblyaiKey: !!providerKeys.assemblyai,
    setupCompleted: !!r.setupCompleted,
    defaultEditor: r.defaultEditor ?? null,
    useInternalEditor: r.useInternalEditor != null ? !!r.useInternalEditor : null,
    terminalShell: r.terminalShell ?? null,
    // SAFETY: tool_permissions is a text column, so a truthy value here is already a string.
    toolPermissions: r.toolPermissions ? JSON.parse(r.toolPermissions as string) : null,
    theme: r.theme ?? null,
    utilityModel: parseUtilityModel(r.utilityModel),
    threadRecapEnabled: r.threadRecapEnabled !== 0,
    threadRecapMinAbsenceMinutes:
      r.threadRecapMinAbsenceMinutes ?? DEFAULT_THREAD_RECAP_MIN_ABSENCE_MINUTES,
    desktopToolsEnabled: r.desktopToolsEnabled === 1,
    desktopFramesEnabled: r.desktopFramesEnabled !== 0,
    desktopCursorEnabled: r.desktopCursorEnabled !== 0,
    desktopHeadedEnabled: r.desktopHeadedEnabled === 1,
    deviceMaxEmulators: r.deviceMaxEmulators ?? DEFAULT_DEVICE_MAX_EMULATORS,
    threadMessageLimits: {
      ...DEFAULT_THREAD_MESSAGE_LIMITS,
      ...parseThreadMessageLimits(r.threadMessageLimits),
    },
    agentThreadModels: parseAgentThreadModels(r.agentThreadModels),
    autoModelLevels: resolveAutoModelLevels(parseAutoModelLevels(r.autoModelLevels)),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export async function upsertProfile(
  userId: string,
  updates: {
    gitName?: string;
    gitEmail?: string;
    providerKey?: { id: string; value: string | null };
    githubToken?: string | null;
    assemblyaiApiKey?: string | null;
    setupCompleted?: boolean;
    defaultEditor?: string;
    useInternalEditor?: boolean;
    terminalShell?: string;
    toolPermissions?: Record<string, string>;
    theme?: string;
    utilityModel?: UtilityModelSetting | null;
    threadRecapEnabled?: boolean;
    threadRecapMinAbsenceMinutes?: number;
    desktopToolsEnabled?: boolean;
    desktopFramesEnabled?: boolean;
    desktopCursorEnabled?: boolean;
    desktopHeadedEnabled?: boolean;
    deviceMaxEmulators?: number;
    threadMessageLimits?: ThreadMessageLimitChanges;
    agentThreadModels?: AgentThreadModel[];
    autoModelLevels?: AutoModelLevelChanges;
  },
): Promise<UserProfile> {
  // Handle provider keys (new generic + legacy fields)
  if (updates.providerKey) {
    await setProviderKey(userId, updates.providerKey.id, updates.providerKey.value);
  }
  if (updates.githubToken !== undefined) {
    await setProviderKey(userId, 'github', updates.githubToken);
  }
  if (updates.assemblyaiApiKey !== undefined) {
    await setProviderKey(userId, 'assemblyai', updates.assemblyaiApiKey);
  }

  const now = new Date().toISOString();
  const existing = await getProfile(userId);

  if (existing) {
    const set: Partial<typeof userProfiles.$inferInsert> = { updatedAt: now };
    if (updates.gitName !== undefined) set.gitName = updates.gitName || null;
    if (updates.gitEmail !== undefined) set.gitEmail = updates.gitEmail || null;
    if (updates.setupCompleted !== undefined) set.setupCompleted = updates.setupCompleted ? 1 : 0;
    if (updates.defaultEditor !== undefined) set.defaultEditor = updates.defaultEditor;
    if (updates.useInternalEditor !== undefined)
      set.useInternalEditor = updates.useInternalEditor ? 1 : 0;
    if (updates.terminalShell !== undefined) set.terminalShell = updates.terminalShell;
    if (updates.toolPermissions !== undefined)
      set.toolPermissions = JSON.stringify(updates.toolPermissions);
    if (updates.theme !== undefined) set.theme = updates.theme;
    if (updates.utilityModel !== undefined)
      set.utilityModel = serializeUtilityModel(updates.utilityModel);
    if (updates.threadRecapEnabled !== undefined)
      set.threadRecapEnabled = updates.threadRecapEnabled ? 1 : 0;
    if (updates.threadRecapMinAbsenceMinutes !== undefined)
      set.threadRecapMinAbsenceMinutes = updates.threadRecapMinAbsenceMinutes;
    if (updates.desktopToolsEnabled !== undefined)
      set.desktopToolsEnabled = updates.desktopToolsEnabled ? 1 : 0;
    if (updates.desktopFramesEnabled !== undefined)
      set.desktopFramesEnabled = updates.desktopFramesEnabled ? 1 : 0;
    if (updates.desktopCursorEnabled !== undefined)
      set.desktopCursorEnabled = updates.desktopCursorEnabled ? 1 : 0;
    if (updates.desktopHeadedEnabled !== undefined)
      set.desktopHeadedEnabled = updates.desktopHeadedEnabled ? 1 : 0;
    if (updates.deviceMaxEmulators !== undefined)
      set.deviceMaxEmulators = updates.deviceMaxEmulators;
    if (updates.threadMessageLimits !== undefined)
      set.threadMessageLimits = JSON.stringify({
        ...(await changedThreadMessageLimits(userId)),
        ...updates.threadMessageLimits,
      });
    if (updates.agentThreadModels !== undefined)
      set.agentThreadModels = JSON.stringify(updates.agentThreadModels);
    if (updates.autoModelLevels !== undefined)
      await saveAutoModelLevels(userId, updates.autoModelLevels);

    await db.update(userProfiles).set(set).where(eq(userProfiles.userId, userId));
  } else {
    await db.insert(userProfiles).values({
      id: nanoid(),
      userId,
      setupCompleted: updates.setupCompleted ? 1 : 0,
      gitName: updates.gitName ?? null,
      gitEmail: updates.gitEmail ?? null,
      defaultEditor: updates.defaultEditor ?? null,
      useInternalEditor:
        updates.useInternalEditor != null ? (updates.useInternalEditor ? 1 : 0) : null,
      terminalShell: updates.terminalShell ?? null,
      toolPermissions: updates.toolPermissions ? JSON.stringify(updates.toolPermissions) : null,
      theme: updates.theme ?? null,
      utilityModel: serializeUtilityModel(updates.utilityModel ?? null),
      threadRecapEnabled: updates.threadRecapEnabled === false ? 0 : 1,
      threadRecapMinAbsenceMinutes:
        updates.threadRecapMinAbsenceMinutes ?? DEFAULT_THREAD_RECAP_MIN_ABSENCE_MINUTES,
      desktopToolsEnabled: updates.desktopToolsEnabled ? 1 : 0,
      desktopFramesEnabled: updates.desktopFramesEnabled === false ? 0 : 1,
      desktopCursorEnabled: updates.desktopCursorEnabled === false ? 0 : 1,
      desktopHeadedEnabled: updates.desktopHeadedEnabled ? 1 : 0,
      deviceMaxEmulators: updates.deviceMaxEmulators ?? DEFAULT_DEVICE_MAX_EMULATORS,
      threadMessageLimits: updates.threadMessageLimits
        ? JSON.stringify(updates.threadMessageLimits)
        : null,
      agentThreadModels: updates.agentThreadModels
        ? JSON.stringify(updates.agentThreadModels)
        : null,
      autoModelLevels: updates.autoModelLevels ? JSON.stringify(updates.autoModelLevels) : null,
      createdAt: now,
      updatedAt: now,
    });
  }

  return (await getProfile(userId))!;
}

export async function isSetupCompleted(userId: string): Promise<boolean> {
  const rows = await db
    .select({ setupCompleted: userProfiles.setupCompleted })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  return !!rows[0]?.setupCompleted;
}

// ── Built-in provider selection ──────────────────────────────
// Persists which built-in ACP providers a user has enabled in the model picker
// (Settings > Providers). The runner registry is process-global and resets to
// the FUNNY_PROVIDERS default on restart; storing the selection here lets the
// runner restore it on startup so toggles survive a restart.

/**
 * Get the user's persisted built-in ACP provider selection.
 * Returns the enabled id list, or null when no override has been stored
 * (meaning "all built-ins active" — no regression vs. the default).
 */
export async function getBuiltinProviderSettings(userId: string): Promise<string[] | null> {
  const rows = await db
    .select({ value: userProfiles.activeBuiltinProviders })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  const raw = rows[0]?.value;
  if (!raw) return null;
  const parsed = parseStoredJson(
    builtinProvidersSchema,
    raw,
    'user_profiles.active_builtin_providers',
  );
  return parsed.ok ? parsed.value : null;
}

/**
 * Set (or clear) the user's built-in ACP provider selection. Pass `null` to
 * remove the override and fall back to the FUNNY_PROVIDERS default.
 */
export async function setBuiltinProviderSettings(
  userId: string,
  active: string[] | null,
): Promise<void> {
  const now = new Date().toISOString();
  const value = active === null ? null : JSON.stringify(active);
  const rows = await db
    .select({ id: userProfiles.id })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));

  if (rows.length > 0) {
    await db
      .update(userProfiles)
      .set({ activeBuiltinProviders: value, updatedAt: now })
      .where(eq(userProfiles.userId, userId));
  } else {
    await db.insert(userProfiles).values({
      id: nanoid(),
      userId,
      activeBuiltinProviders: value,
      setupCompleted: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
}

// ── Runner Invite Token ─────────────────────────────────

/**
 * Default lifetime for a runner invite token. Chosen to balance operator
 * convenience (setting up a new runner machine days after generating the
 * token) against the blast radius of a leaked token.
 */
const RUNNER_INVITE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The invite token's columns: its hash and its encrypted copy. */
function storedInviteToken(token: string) {
  const { tokenHash, tokenEnc } = storeToken(token);
  return { runnerInviteTokenHash: tokenHash, runnerInviteTokenEnc: tokenEnc };
}

async function upsertInviteToken(userId: string): Promise<string> {
  const token = `utkn_${nanoid(32)}`;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + RUNNER_INVITE_TOKEN_TTL_MS).toISOString();

  const rows = await db
    .select({ id: userProfiles.id })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));

  if (rows.length > 0) {
    await db
      .update(userProfiles)
      .set({
        ...storedInviteToken(token),
        runnerInviteTokenExpiresAt: expiresAt,
        runnerInviteTokenUsedAt: null,
        updatedAt: now,
      })
      .where(eq(userProfiles.userId, userId));
  } else {
    await db.insert(userProfiles).values({
      id: nanoid(),
      userId,
      ...storedInviteToken(token),
      runnerInviteTokenExpiresAt: expiresAt,
      setupCompleted: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  return token;
}

/**
 * Return the runner invite token for a user.
 *
 * Security H5: tokens have a bounded lifetime (`RUNNER_INVITE_TOKEN_TTL_MS`)
 * and are single-use. If the current token is expired or already consumed,
 * a fresh one is minted automatically — same semantics as before from the
 * caller's perspective, but invalidates leaked/old tokens.
 */
export async function getOrCreateRunnerInviteToken(userId: string): Promise<string> {
  const rows = await db
    .select({
      tokenHash: userProfiles.runnerInviteTokenHash,
      tokenEnc: userProfiles.runnerInviteTokenEnc,
      runnerInviteTokenExpiresAt: userProfiles.runnerInviteTokenExpiresAt,
      runnerInviteTokenUsedAt: userProfiles.runnerInviteTokenUsedAt,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));

  const existing = rows[0];
  const nowMs = Date.now();
  const stillValid =
    existing &&
    !existing.runnerInviteTokenUsedAt &&
    existing.runnerInviteTokenExpiresAt &&
    Date.parse(existing.runnerInviteTokenExpiresAt) > nowMs;
  const kept = stillValid ? readStoredToken(existing) : null;
  if (kept !== null) return kept;

  return upsertInviteToken(userId);
}

/** Regenerate the runner invite token, invalidating the previous one for new registrations. */
export async function rotateRunnerInviteToken(userId: string): Promise<string> {
  return upsertInviteToken(userId);
}

/**
 * Validate a runner invite token and return the userId it belongs to.
 *
 * Returns null if the token is unknown, expired, or has already been
 * consumed, or if its account was removed or is banned. On success the token is marked as used (single-use): subsequent
 * presentations are rejected. Legacy tokens (no `expires_at`) are treated as
 * expired so they must be rotated.
 */
export async function validateRunnerInviteToken(token: string): Promise<string | null> {
  const tokenHash = hashToken(token);
  const rows = await db
    .select({
      userId: userProfiles.userId,
      expiresAt: userProfiles.runnerInviteTokenExpiresAt,
      usedAt: userProfiles.runnerInviteTokenUsedAt,
    })
    .from(userProfiles)
    .where(eq(userProfiles.runnerInviteTokenHash, tokenHash));

  const row = rows[0];
  if (!row) return null;
  if (row.usedAt) return null;
  if (!row.expiresAt) return null;
  if (Date.parse(row.expiresAt) <= Date.now()) return null;
  if (!(await isActiveAccount(row.userId))) return null;

  // Mark consumed before returning so a replayed token after this point is
  // rejected even if the caller re-uses it concurrently. Conditional update
  // on `runner_invite_token_used_at IS NULL` makes this atomic against a
  // concurrent second validation.
  const usedAt = new Date().toISOString();
  const updated = await db
    .update(userProfiles)
    .set({ runnerInviteTokenUsedAt: usedAt })
    .where(
      and(
        eq(userProfiles.runnerInviteTokenHash, tokenHash),
        isNull(userProfiles.runnerInviteTokenUsedAt),
      ),
    )
    .returning({ userId: userProfiles.userId });

  if (updated.length === 0) return null;
  return row.userId;
}
