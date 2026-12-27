import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PortAllocation } from '@funny/core/ports';

/** A folder that looks like a linked worktree whose ports were recorded. Remove `root` after. */
export function worktreeWithPorts(ports: PortAllocation[]) {
  const root = mkdtempSync(join(tmpdir(), 'worktree-ports-'));
  const gitDir = join(root, 'admin');
  const worktree = join(root, 'worktree');
  mkdirSync(gitDir);
  mkdirSync(worktree);
  writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`);
  writeFileSync(join(gitDir, 'funny-ports.json'), JSON.stringify(ports));
  return { root, worktree };
}
