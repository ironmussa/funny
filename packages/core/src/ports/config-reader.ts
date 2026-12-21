import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

import type { FunnyProjectConfig } from '@funny/shared';
import {
  checkFunnyProjectConfig,
  sparseExcludePatterns,
  type FunnyConfigCheck,
  type SparseExcludePatterns,
} from '@funny/shared/funny-config-schema';

const CONFIG_FILENAME = '.funny.json';

/** The project's `.funny.json` as funny reads it; `found: false` when there is none. */
export interface LoadedProjectConfig extends FunnyConfigCheck {
  found: boolean;
}

/**
 * Reads `.funny.json` from the project root with what is wrong in it: an error
 * means the whole file is ignored (`config` is null), a warning names a part
 * that is. Setup reports both on the thread; `readProjectConfig` keeps only the
 * config.
 */
export function loadProjectConfig(projectPath: string): LoadedProjectConfig {
  const configPath = resolve(projectPath, CONFIG_FILENAME);
  if (!existsSync(configPath)) return { found: false, config: null, errors: [], warnings: [] };
  let raw: string;
  try {
    raw = readFileSync(configPath, 'utf-8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { found: true, config: null, errors: [`cannot read: ${reason}`], warnings: [] };
  }
  return { found: true, ...checkFunnyProjectConfig(raw) };
}

export function readProjectConfig(projectPath: string): FunnyProjectConfig | null {
  return loadProjectConfig(projectPath).config;
}

/**
 * The sparse-checkout patterns of the project's `worktree.exclude`, read from
 * its checkout (openspec worktree-sparse-checkout). Pass them to
 * `createWorktree` as `sparseExclude`.
 */
export function worktreeSparseExclude(projectPath: string): SparseExcludePatterns {
  return sparseExcludePatterns(readProjectConfig(projectPath));
}
