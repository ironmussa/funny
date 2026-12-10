/**
 * @domain subdomain: Extensions
 * @domain subdomain-type: generic
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: ClaudeBinary
 *
 * Runs `claude mcp list` for the MCP panel. The command connects to every
 * server to report its status; with many servers (or one that hangs) it can
 * take the whole timeout. After it fails, the same project and profile are not
 * asked again for a while, so the panel answers from the config files at once
 * instead of waiting the timeout on every open.
 */

import { resolve } from 'node:path';

import { execute } from '@funny/core/git';

import { log } from '../lib/logger.js';
import { claudeProfileEnv } from '../utils/claude-profile-paths.js';

const MCP_LIST_TIMEOUT_MS = 15_000;
const MCP_LIST_FAILURE_BACKOFF_MS = 60_000;
const mcpListFailedAt = new Map<string, number>();

function mcpListKey(projectPath: string, claudeConfigDir: string | undefined): string {
  return `${resolve(projectPath)}\0${claudeConfigDir ?? ''}`;
}

function inMcpListBackoff(key: string): boolean {
  const at = mcpListFailedAt.get(key);
  if (at === undefined) return false;
  if (Date.now() - at < MCP_LIST_FAILURE_BACKOFF_MS) return true;
  mcpListFailedAt.delete(key);
  return false;
}

/** Test-only: forget failed `claude mcp list` runs. */
export function resetMcpListBackoffForTests(): void {
  mcpListFailedAt.clear();
}

/** `claude mcp list`'s output, or null when the CLI failed, timed out or exited non-zero. */
export async function runClaudeMcpList(
  binary: string,
  projectPath: string,
  claudeConfigDir: string | undefined,
): Promise<string | null> {
  const key = mcpListKey(projectPath, claudeConfigDir);
  if (inMcpListBackoff(key)) return null;
  let failure: string;
  try {
    const result = await execute(binary, ['mcp', 'list'], {
      cwd: projectPath,
      env: claudeProfileEnv(claudeConfigDir),
      reject: false,
      timeout: MCP_LIST_TIMEOUT_MS,
    });
    if (result.exitCode === 0) {
      mcpListFailedAt.delete(key);
      return result.stdout.trim();
    }
    failure = `exit ${result.exitCode}: ${result.stderr.trim().slice(0, 300)}`;
  } catch (e) {
    failure = String(e);
  }
  mcpListFailedAt.set(key, Date.now());
  log.warn('claude mcp list failed; listing the configured MCP servers without their status', {
    namespace: 'mcp-service',
    error: failure,
  });
  return null;
}
