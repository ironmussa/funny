/**
 * The runner of a thread sandbox (change thread-sandboxes): provisioned by the
 * server on a machine the user never configured. Its env carries the sandbox's
 * LLM proxy token, which no other runner has.
 */

import type { ResolvedAgentExecutionProfileResponse } from '@funny/shared';
import {
  SANDBOX_PUBLIC_BACKUP_ENV,
  SANDBOX_VARIANT_ENV,
  sandboxVariantRunsReadOnly,
} from '@funny/shared/sandbox-variant';

export function isSandboxRunner(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return !!env.FUNNY_LLM_PROXY_TOKEN?.trim();
}

/** Whether the thread's owner lets this sandbox copy its work to a public repository. */
export function allowsPublicBackup(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[SANDBOX_PUBLIC_BACKUP_ENV] === '1';
}

/**
 * An agent profile as it applies on this runner. A profile's `CLAUDE_CONFIG_DIR`
 * is a directory on the user's own machine (e.g. `/home/me/.claude-work`); on a
 * sandbox it does not exist and cannot be created, so Claude could not save its
 * transcript and every follow-up failed to resume. Sandboxes use the default
 * config dir instead (their credential comes through the LLM proxy anyway).
 */
export function profileForThisRunner(
  resolved: ResolvedAgentExecutionProfileResponse,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedAgentExecutionProfileResponse {
  if (!isSandboxRunner(env) || !('CLAUDE_CONFIG_DIR' in resolved.env)) return resolved;
  const { CLAUDE_CONFIG_DIR: _machinePath, ...portable } = resolved.env;
  return { ...resolved, env: portable };
}

/** Why this sandbox cannot run a read-only thread's agent, or null when it can. */
export function readOnlySandboxProblem(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return sandboxVariantRunsReadOnly(env[SANDBOX_VARIANT_ENV])
    ? null
    : 'A read-only thread cannot run in a Windows sandbox: only Linux can hold its agent to reading.';
}
