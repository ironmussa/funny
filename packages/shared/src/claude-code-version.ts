/**
 * The Claude Code versions funny names (openspec `claude-cli-from-host`).
 * Browser-safe. The numbers live in `claude-code-version.json` because the
 * deploy and sandbox install scripts read them too.
 */
import versions from './claude-code-version.json';

/** What server and sandbox runners install. */
export const CLAUDE_CODE_PINNED_VERSION: string = versions.pinned;

/** The oldest version funny supports; a read-only thread refuses anything older. */
export const CLAUDE_CODE_MIN_VERSION: string = versions.minimum;

const VERSION_PATTERN = /(\d+)\.(\d+)\.(\d+)/;

function triple(version: string): [number, number, number] | null {
  const match = VERSION_PATTERN.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** The `x.y.z` in what `claude --version` prints (`2.1.322 (Claude Code)`), or null. */
export function parseClaudeCodeVersion(output: string): string | null {
  const parts = triple(output);
  return parts ? parts.join('.') : null;
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. A version that does not parse sorts as 0.0.0. */
export function compareClaudeCodeVersions(a: string, b: string): number {
  const left = triple(a) ?? [0, 0, 0];
  const right = triple(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/** Whether a version read from an executable is at or above `needed`. */
export function claudeCodeVersionMeets(found: string, needed: string): boolean {
  return compareClaudeCodeVersions(found, needed) >= 0;
}
