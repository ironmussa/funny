/**
 * The 5-hour usage of the login behind a sandbox's model calls, as Anthropic
 * says it in the headers of each answer to a subscription token. The issue
 * factory holds its queue on it (issue #799); a sandbox's own report is not
 * taken, since others may work in that machine.
 */

import { errorMessage } from '@funny/shared/errors';
import type { JsonObject } from '@funny/shared/json';
import { eq } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { getProjectBinding } from '../agent-execution-profile-repository.js';
import { recordAccountUsage } from '../factory/runs/index.js';
import type { LlmProxyGrant } from './llm-proxy-tokens.js';

const UTILIZATION_HEADER = 'anthropic-ratelimit-unified-5h-utilization';
const RESET_HEADER = 'anthropic-ratelimit-unified-5h-reset';

export interface FiveHourUsage {
  /** Percent of the window used. */
  utilization: number;
  /** ISO 8601, or null when the answer did not say. */
  resetsAt: string | null;
}

/** The usage an answer carries, or null: an API key's answers say none. */
export function fiveHourUsageOf(headers: Headers): FiveHourUsage | null {
  const used = headers.get(UTILIZATION_HEADER)?.trim();
  const fraction = used ? Number(used) : Number.NaN;
  if (!Number.isFinite(fraction) || fraction < 0) return null;
  const reset = new Date(Number(headers.get(RESET_HEADER) ?? Number.NaN) * 1000);
  const known = !Number.isNaN(reset.getTime()) && reset.getTime() > 0;
  return {
    utilization: Math.round(fraction * 10_000) / 100,
    resetsAt: known ? reset.toISOString() : null,
  };
}

/**
 * Keep a reading for the thread's owner, under the login an agent of its project
 * uses: the profile bound to it for Claude, else the default one. Never rejects.
 */
export async function recordProxiedUsage(
  { userId, threadId }: LlmProxyGrant,
  { utilization, resetsAt }: FiveHourUsage,
): Promise<void> {
  try {
    const [thread] = await db
      .select({ projectId: threads.projectId })
      .from(threads)
      .where(eq(threads.id, threadId));
    const profile = thread?.projectId
      ? (await getProjectBinding(thread.projectId, userId)).profile
      : null;
    const data: JsonObject = {
      provider: 'claude',
      profileId: profile?.provider === 'claude' ? profile.id : null,
      usage: { windows: [{ key: 'five_hour', utilization, resetsAt }] },
    };
    await recordAccountUsage(userId, data);
  } catch (error) {
    log.warn("The usage of a sandbox's login could not be kept", {
      namespace: 'llm-proxy',
      threadId,
      error: errorMessage(error),
    });
  }
}
