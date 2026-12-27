/**
 * The ports a worktree was given (openspec `agent-ports`), kept in its git
 * directory (`<repo>/.git/worktrees/<name>/funny-ports.json`): out of the
 * checkout, so a branch can neither bring nor commit it, and git removes it
 * with the worktree. The main checkout has no such file, hence no ports.
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';

import { parseStoredJson } from '@funny/shared/json-validation';
import { validateSecretName } from '@funny/shared/project-secrets';
import { z } from 'zod';

import { resolveGitDir } from '../git/worktree.js';
import type { PortAllocation } from './port-allocator.js';

const PORTS_FILE = 'funny-ports.json';

const worktreePortsSchema = z.array(
  z.object({
    groupName: z.string(),
    port: z.number().int().min(1).max(65535),
    envVars: z.array(z.string()),
  }),
);

/** The ports file of the linked worktree that holds `dir`; null outside of one. */
function portsFileOf(dir: string): string | null {
  let root = resolve(dir);
  while (!existsSync(join(root, '.git'))) {
    const parent = dirname(root);
    if (parent === root) return null;
    root = parent;
  }
  const gitDir = resolveGitDir(root);
  // A main checkout's `.git` is the directory itself: it was given no ports.
  return gitDir === join(root, '.git') ? null : join(gitDir, PORTS_FILE);
}

/** Records the ports of a worktree. Does nothing where there is no linked worktree. */
export function writeWorktreePorts(worktreePath: string, ports: readonly PortAllocation[]): void {
  const file = portsFileOf(worktreePath);
  if (file) writeFileSync(file, `${JSON.stringify(ports, null, 2)}\n`, 'utf-8');
}

/**
 * The ports of the worktree that holds `dir`, with the variables they may go
 * in: a name that changes how a process starts (`PATH`, `NODE_OPTIONS`) is left
 * out, as for a project secret. Empty without a readable, valid record.
 */
export function readWorktreePorts(dir: string): PortAllocation[] {
  const file = portsFileOf(dir);
  if (!file || !existsSync(file)) return [];
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch {
    return [];
  }
  const parsed = parseStoredJson(worktreePortsSchema, raw, PORTS_FILE);
  if (!parsed.ok) return [];
  return parsed.value.map((group) => ({
    ...group,
    envVars: group.envVars.filter((name) => validateSecretName(name) === null),
  }));
}

/** Ports as the variables their groups declare. */
export function portVariables(ports: readonly PortAllocation[]): Record<string, string> {
  return Object.fromEntries(
    ports.flatMap(({ port, envVars }) => envVars.map((name) => [name, String(port)])),
  );
}

/** What a command run in `dir` gets of its worktree's ports. */
export function worktreePortEnv(dir: string): Record<string, string> {
  return portVariables(readWorktreePorts(dir));
}
