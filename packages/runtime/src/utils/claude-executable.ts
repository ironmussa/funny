/**
 * The runner's side of the Claude Code executable (openspec
 * `claude-cli-from-host`): the one resolver lives in `@funny/core/agents`;
 * this module logs what it resolves and gives `claude mcp` its path.
 */

import {
  claudeCodeRefusalOf,
  describeClaudeExecutableError,
  observeClaudeExecutable,
  resolveClaudeExecutable,
  type ClaudeExecutable,
} from '@funny/core/agents/claude-executable';

import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';

/** Log the first resolved executable and each change of it (path, version, source). */
export function logClaudeExecutableChanges(): void {
  observeClaudeExecutable((executable: ClaudeExecutable) => {
    log.info('Claude Code executable', {
      namespace: 'claude-executable',
      path: executable.path,
      version: executable.version,
      source: executable.source,
      skippedPath: executable.skipped?.path,
      skippedVersion: executable.skipped?.version,
    });
  });
}

/** The executable `claude mcp` and sign-in run; throws with the user-facing reason when there is none. */
export function claudeBinaryPath(): string {
  const resolved = resolveClaudeExecutable();
  if (resolved.isErr()) throw new Error(describeClaudeExecutableError(resolved.error));
  return resolved.value.path;
}

/**
 * Count a Claude start refused for its executable (`agent.start.refused`, by
 * reason), so a fleet-wide problem after an SDK or Claude Code change shows.
 * Any other error counts nothing.
 */
export function countRefusedClaudeStart(error: Error): void {
  const reason = claudeCodeRefusalOf(error);
  if (reason) metric('agent.start.refused', 1, { unit: '1', type: 'sum', attributes: { reason } });
}
