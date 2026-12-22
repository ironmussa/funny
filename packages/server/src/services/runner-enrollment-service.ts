/**
 * Device-link runner enrollment service.
 *
 * Implements the OAuth-2.0-Device-Authorization-Grant-shaped flow that lets a
 * zero-config runner connect without a hand-carried token or shared secret:
 *
 *   1. The runner calls `startEnrollment()` → gets a short `userCode` (for the
 *      human) and a long `pollToken` (kept by the runner; only its hash is
 *      stored).
 *   2. A logged-in user enters the `userCode` in the funny UI and `approve()`s
 *      it. Approval registers a runner under that user and stages the runner's
 *      bearer token for one-time delivery.
 *   3. The runner polls `pollByToken()`; once approved it receives the
 *      credentials exactly once (status pending → approved → consumed): the
 *      bearer token plus its OWN forwarding key `K_r` (see
 *      `@funny/shared/auth/runner-keys`). The deployment-wide
 *      `RUNNER_AUTH_SECRET` is NEVER delivered (security H1): it would let any
 *      logged-in user who approves a runner mint forwarded identities for every
 *      other runner and authenticate to the server as `isRunner`.
 *
 * Enrollments self-expire after {@link ENROLLMENT_TTL_MS}; expired rows are
 * swept lazily on each entry point. This module follows the plain-async / throw
 * convention of its sibling runner services (runner-manager, profile-service).
 */

import { createHash, randomInt } from 'crypto';

import { deriveRunnerForwardingKey } from '@funny/shared/auth/runner-keys';
import type { EnrollmentInfo } from '@funny/shared/runner-protocol';
import { eq, lt, and } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import { db } from '../db/index.js';
import { runnerEnrollments } from '../db/schema.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { log } from '../lib/logger.js';
import { isActiveAccount } from './account-state.js';
import * as rm from './runner-manager.js';

/** How long a pending enrollment stays valid before it must be restarted. */
const ENROLLMENT_TTL_MS = 15 * 60 * 1000;
/** Suggested seconds between runner poll attempts. */
const ENROLLMENT_POLL_INTERVAL_S = 3;
/**
 * Unknown or expired codes a user may look up or approve within the window
 * before both are refused (anti-brute-force). A wrong code matches no row, so
 * the count is per user, not per enrollment; the lookup and the approval are
 * tRPC procedures, outside the `/api/runners/enroll/*` request limit.
 */
const ENROLLMENT_MAX_WRONG_CODES = 10;
const WRONG_CODE_WINDOW_MS = ENROLLMENT_TTL_MS;
const wrongCodes = new Map<string, number[]>();

function recentWrongCodes(userId: string, now = Date.now()): number[] {
  const recent = (wrongCodes.get(userId) ?? []).filter((t) => now - t < WRONG_CODE_WINDOW_MS);
  if (recent.length > 0) wrongCodes.set(userId, recent);
  else wrongCodes.delete(userId);
  return recent;
}

/** Whether `userId` tried too many wrong codes lately to look up or approve one. */
export function enrollmentLocked(userId: string): boolean {
  return recentWrongCodes(userId).length >= ENROLLMENT_MAX_WRONG_CODES;
}

function noteWrongCode(userId: string): void {
  wrongCodes.set(userId, [...recentWrongCodes(userId), Date.now()]);
}

/** Code attempts of each user still being checked: each counts against the limit until it settles. */
const attemptsInFlight = new Map<string, number>();

/**
 * Take a place for one code attempt of `userId` in the same step as the
 * limit check: null when its recent wrong codes and its attempts still being
 * checked reach the limit, so a burst of parallel guesses cannot all pass the
 * check before the first miss is counted. The returned function settles the
 * attempt once, counting it as a wrong code when `wrong`.
 */
function admitCodeAttempt(userId: string): ((wrong: boolean) => void) | null {
  const inFlight = attemptsInFlight.get(userId) ?? 0;
  if (recentWrongCodes(userId).length + inFlight >= ENROLLMENT_MAX_WRONG_CODES) return null;
  attemptsInFlight.set(userId, inFlight + 1);
  let settled = false;
  return (wrong) => {
    if (settled) return;
    settled = true;
    const left = (attemptsInFlight.get(userId) ?? 1) - 1;
    if (left > 0) attemptsInFlight.set(userId, left);
    else attemptsInFlight.delete(userId);
    if (wrong) noteWrongCode(userId);
  };
}

/** Run one code attempt of `userId` under `admitCodeAttempt`; `locked` when it is refused. */
async function codeAttempt<T>(
  userId: string,
  attempt: () => Promise<T>,
  isWrong: (result: T) => boolean,
): Promise<T | 'locked'> {
  const settle = admitCodeAttempt(userId);
  if (!settle) return 'locked';
  try {
    const result = await attempt();
    settle(isWrong(result));
    return result;
  } catch (error) {
    settle(false);
    throw error;
  }
}

/**
 * User-code alphabet: uppercase + digits with visually ambiguous characters
 * removed (no O/0, I/1, L). Keeps the code easy to read aloud and type while
 * staying high-entropy enough that, combined with rate limiting, it can't be
 * enumerated within the TTL.
 */
const USER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const USER_CODE_LENGTH = 8; // 31^8 ≈ 8.5e11 combinations

function generateUserCode(): string {
  let raw = '';
  for (let i = 0; i < USER_CODE_LENGTH; i++) {
    raw += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  }
  // Group as XXXX-XXXX for readability.
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Normalize user input: uppercase, strip spaces/dashes so "wxyz 1234" matches. */
function normalizeUserCode(input: string): string {
  const cleaned = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.length === USER_CODE_LENGTH
    ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`
    : input.trim().toUpperCase();
}

function hashPollToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Delete enrollments past their expiry. Best-effort; called on each entry. */
async function sweepExpired(nowIso = new Date().toISOString()): Promise<void> {
  try {
    await db.delete(runnerEnrollments).where(lt(runnerEnrollments.expiresAt, nowIso));
  } catch (err) {
    log.warn('Failed to sweep expired runner enrollments', {
      namespace: 'runner',
      error: String(err),
    });
  }
}

export interface StartEnrollmentResult {
  userCode: string;
  pollToken: string;
  expiresIn: number;
  interval: number;
}

/** Begin a device-link enrollment for a runner (public, unauthenticated). */
export async function startEnrollment(input: {
  hostname: string;
  os: string;
  ip: string;
}): Promise<StartEnrollmentResult> {
  await sweepExpired();

  const nowMs = Date.now();
  const userCode = generateUserCode();
  const pollToken = `rpt_${nanoid(40)}`;
  const expiresAt = new Date(nowMs + ENROLLMENT_TTL_MS).toISOString();

  await db.insert(runnerEnrollments).values({
    id: nanoid(),
    userCode,
    pollTokenHash: hashPollToken(pollToken),
    status: 'pending',
    hostname: input.hostname,
    os: input.os,
    ip: input.ip,
    failedAttempts: 0,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt,
  });

  log.info('Runner enrollment started', {
    namespace: 'runner',
    hostname: input.hostname,
    os: input.os,
  });

  return {
    userCode,
    pollToken,
    expiresIn: Math.floor(ENROLLMENT_TTL_MS / 1000),
    interval: ENROLLMENT_POLL_INTERVAL_S,
  };
}

/**
 * Look up a pending enrollment's metadata for the approval confirm dialog. An
 * unknown code counts against `userId`; `locked` once it tried too many.
 */
export function getByUserCode(
  userCode: string,
  userId: string,
): Promise<EnrollmentInfo | null | 'locked'> {
  return codeAttempt(
    userId,
    () => lookUp(userCode),
    (info) => info === null,
  );
}

async function lookUp(userCode: string): Promise<EnrollmentInfo | null> {
  await sweepExpired();
  const code = normalizeUserCode(userCode);
  const rows = await db
    .select()
    .from(runnerEnrollments)
    .where(and(eq(runnerEnrollments.userCode, code), eq(runnerEnrollments.status, 'pending')))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    userCode: row.userCode,
    hostname: row.hostname,
    os: row.os,
    ip: row.ip ?? '',
    createdAt: row.createdAt,
  };
}

export type ApproveResult =
  | { ok: true; runnerId: string }
  | { ok: false; reason: 'not_found' | 'expired' | 'already_approved' | 'locked' };

/**
 * Approve a pending enrollment (authenticated). Registers a runner under the
 * approving user and stages its credentials for one-time delivery via poll.
 */
export async function approve(userCode: string, userId: string): Promise<ApproveResult> {
  const result = await codeAttempt(
    userId,
    () => approveCode(userCode, userId),
    (r) => !r.ok && (r.reason === 'not_found' || r.reason === 'expired'),
  );
  return result === 'locked' ? { ok: false, reason: 'locked' } : result;
}

async function approveCode(userCode: string, userId: string): Promise<ApproveResult> {
  await sweepExpired();
  const code = normalizeUserCode(userCode);

  const rows = await db
    .select()
    .from(runnerEnrollments)
    .where(eq(runnerEnrollments.userCode, code))
    .limit(1);
  const row = rows[0];

  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status === 'approved' || row.status === 'consumed') {
    return { ok: false, reason: 'already_approved' };
  }
  if (Date.parse(row.expiresAt) <= Date.now()) return { ok: false, reason: 'expired' };

  // Claim the approval first: pending → approved is a compare-and-set, so of
  // two approvals at once only one registers a runner. The credentials are
  // staged below; until then a poll still reads `pending`.
  const claimed = await db
    .update(runnerEnrollments)
    .set({ status: 'approved', approverUserId: userId })
    .where(and(eq(runnerEnrollments.id, row.id), eq(runnerEnrollments.status, 'pending')))
    .returning({ id: runnerEnrollments.id });
  if (claimed.length === 0) return { ok: false, reason: 'already_approved' };

  // Register a runner owned by the approving user; reuses any existing runner
  // for this hostname under the same user (runner-manager handles that).
  let runnerId: string;
  try {
    const registered = await rm.registerRunner(
      { name: `${row.hostname}-funny`, hostname: row.hostname, os: row.os },
      userId,
    );
    runnerId = registered.runnerId;
    await db
      .update(runnerEnrollments)
      .set({ runnerId, runnerTokenEnc: encrypt(registered.token) })
      .where(eq(runnerEnrollments.id, row.id));
  } catch (error) {
    // Registering or staging failed: give the code back, so it can be approved
    // again instead of reading `pending` to the runner until it expires.
    await db
      .update(runnerEnrollments)
      .set({ status: 'pending', approverUserId: null, runnerId: null, runnerTokenEnc: null })
      .where(and(eq(runnerEnrollments.id, row.id), eq(runnerEnrollments.status, 'approved')));
    throw error;
  }

  log.info('Runner enrollment approved', {
    namespace: 'runner',
    runnerId,
    hostname: row.hostname,
    approverUserId: userId,
  });

  return { ok: true, runnerId };
}

export type PollResult =
  | { status: 'pending' }
  | {
      status: 'approved';
      runnerId: string;
      token: string;
      /** The runner's own derived forwarding key — never the root secret. */
      forwardingKey: string;
      ownerUserId: string;
    }
  | { status: 'invalid' };

/**
 * Poll an enrollment by its poll token (public). Returns `pending` until
 * approved, then the credentials exactly once (the row transitions to
 * `consumed`). Unknown/expired/already-consumed tokens return `invalid`.
 */
export async function pollByToken(pollToken: string): Promise<PollResult> {
  await sweepExpired();
  if (!pollToken) return { status: 'invalid' };

  const rows = await db
    .select()
    .from(runnerEnrollments)
    .where(eq(runnerEnrollments.pollTokenHash, hashPollToken(pollToken)))
    .limit(1);
  const row = rows[0];

  if (!row) return { status: 'invalid' };
  if (Date.parse(row.expiresAt) <= Date.now()) return { status: 'invalid' };
  // Approved but its credentials not staged yet: the approval is mid-flight.
  if (row.status === 'pending' || (row.status === 'approved' && !row.runnerTokenEnc)) {
    return { status: 'pending' };
  }
  if (row.status !== 'approved' || !row.runnerId || !row.runnerTokenEnc) {
    // 'consumed' or a malformed approved row — credentials already delivered.
    return { status: 'invalid' };
  }
  // The approver was removed or banned before the runner collected its credentials.
  if (!(await isActiveAccount(row.approverUserId))) return { status: 'invalid' };

  const rootSecret = process.env.RUNNER_AUTH_SECRET ?? '';
  if (!rootSecret) {
    log.warn('Approved enrollment poll but RUNNER_AUTH_SECRET is unset on the server', {
      namespace: 'runner',
      runnerId: row.runnerId,
    });
  }
  const token = decrypt(row.runnerTokenEnc);
  if (token === null) {
    log.error('Approved enrollment cannot be delivered: its credential cannot be decrypted', {
      namespace: 'runner',
      runnerId: row.runnerId,
    });
    return { status: 'invalid' };
  }
  // Per-runner key (security H1): the runner gets K_r, never the root secret.
  const forwardingKey = rootSecret ? deriveRunnerForwardingKey(rootSecret, row.runnerId) : '';

  // Deliver once: approved → consumed is a compare-and-set, so of two polls
  // that both read `approved` only the one that wins the write gets credentials.
  const consumed = await db
    .update(runnerEnrollments)
    .set({ status: 'consumed', runnerTokenEnc: null })
    .where(and(eq(runnerEnrollments.id, row.id), eq(runnerEnrollments.status, 'approved')))
    .returning({ id: runnerEnrollments.id });
  if (consumed.length === 0) return { status: 'invalid' };

  return {
    status: 'approved',
    runnerId: row.runnerId,
    token,
    forwardingKey,
    ownerUserId: row.approverUserId ?? '',
  };
}
