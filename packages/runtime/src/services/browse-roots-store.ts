/**
 * @domain subdomain: Project Management
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The folders outside $HOME the folder picker may open on this runner: the
 * ones the user allowed from the picker (`<data dir>/browse-roots.json`, on
 * this machine, never on the server) and the ones set in `FUNNY_BROWSE_ROOTS`
 * (separated like PATH). Storage only: whether a folder may be a root is
 * decided by `validateBrowseRoot` in `utils/path-scope.ts`, which is also
 * applied to every root read back, so a hand-edited file cannot widen the rule.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { delimiter, dirname, join } from 'path';

import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../lib/data-dir.js';

const storeSchema = z.object({ roots: z.array(z.string()) });

export type BrowseRootSource = 'saved' | 'env';

export interface BrowseRoot {
  path: string;
  source: BrowseRootSource;
}

let storeFile = join(DATA_DIR, 'browse-roots.json');

/** Tests point the store at a temporary file. */
export function setBrowseRootsFileForTests(file: string): void {
  storeFile = file;
}

function readSaved(): string[] {
  if (!existsSync(storeFile)) return [];
  try {
    const parsed = parseStoredJson(storeSchema, readFileSync(storeFile, 'utf8'), storeFile);
    return parsed.ok ? parsed.value.roots : [];
  } catch {
    return [];
  }
}

function writeSaved(roots: string[]): void {
  mkdirSync(dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.tmp`;
  writeFileSync(tmp, JSON.stringify({ roots }, null, 2), { mode: 0o600 });
  renameSync(tmp, storeFile);
}

function readEnv(): string[] {
  const raw = process.env.FUNNY_BROWSE_ROOTS;
  if (!raw) return [];
  return raw
    .split(delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Every configured root, as written (not yet validated). */
export function listBrowseRoots(): BrowseRoot[] {
  const env = readEnv().map((path) => ({ path, source: 'env' as const }));
  const saved = readSaved()
    .filter((path) => !env.some((e) => e.path === path))
    .map((path) => ({ path, source: 'saved' as const }));
  return [...env, ...saved];
}

/** Saves `path` (already validated and resolved); a no-op when it is listed. */
export function saveBrowseRoot(path: string): void {
  const saved = readSaved();
  if (saved.includes(path)) return;
  writeSaved([...saved, path]);
}

/** Removes a saved root; false when it was not saved. */
export function removeBrowseRoot(path: string): boolean {
  const saved = readSaved();
  if (!saved.includes(path)) return false;
  writeSaved(saved.filter((p) => p !== path));
  return true;
}
