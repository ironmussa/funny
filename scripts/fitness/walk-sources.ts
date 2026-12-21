/**
 * The source files a fitness check scans: every `.ts` / `.tsx` file under a
 * directory, skipping `node_modules`, `dist` and `__tests__`. A check that
 * also skips test or story files passes `exclude`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '__tests__']);
const SOURCE = /\.(ts|tsx)$/;

export function* walkSources(dir: string, exclude?: RegExp): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIPPED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walkSources(full, exclude);
    else if (SOURCE.test(entry) && !exclude?.test(entry)) yield full;
  }
}

/**
 * `source` with its comments blanked out, line count kept (blank the comment
 * text, not the newlines), so a match's line number is still the file's.
 */
export function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (c, lead: string) => lead + ' '.repeat(c.length - lead.length));
}

/**
 * Every violation `classify` finds in the sources under `dirs` (relative to
 * `root`), each file named by its repo-relative path with `/` separators
 * (`relative` answers backslashes on Windows).
 */
export function scanSources(
  root: string,
  dirs: readonly string[],
  exclude: RegExp,
  classify: (file: string, source: string) => string[],
): string[] {
  const violations: string[] = [];
  for (const dir of dirs) {
    for (const abs of walkSources(join(root, dir), exclude)) {
      const file = relative(root, abs).split(sep).join('/');
      violations.push(...classify(file, readFileSync(abs, 'utf8')));
    }
  }
  return violations;
}

/**
 * A check's self-test: `classify` must find nothing in each `allowed` fixture
 * and something in each `forbidden` one. Throws on the first that differs.
 */
export function checkFixtures(
  classify: (file: string, source: string) => string[],
  allowed: ReadonlyArray<readonly [string, string]>,
  forbidden: ReadonlyArray<readonly [string, string]>,
): void {
  for (const [file, source] of allowed) {
    const violations = classify(file, source);
    if (violations.length > 0) {
      throw new Error(`self-test: expected no violation for ${source}:\n${violations.join('\n')}`);
    }
  }
  for (const [file, source] of forbidden) {
    if (classify(file, source).length === 0) {
      throw new Error(`self-test: expected a violation for ${file}: ${source}`);
    }
  }
}

/**
 * A check's entry point: its self-test when `--self-test` is given, then the
 * scan of `roots`; prints the violations under `failure` and exits non-zero
 * when there are any.
 */
export function runCheck(check: {
  root: string;
  roots: string[];
  exclude: RegExp;
  classify: (file: string, source: string) => string[];
  selfTest: () => void;
  /** What the check is called in its output (`github gateway`). */
  name: string;
  /** The line above the violations. */
  failure: string;
}): void {
  if (process.argv.includes('--self-test')) {
    check.selfTest();
    console.log(`${check.name} self-test ok`);
  }
  const violations = scanSources(check.root, check.roots, check.exclude, check.classify);
  if (violations.length > 0) {
    console.error(`${check.failure}:\n${violations.join('\n')}`);
    process.exit(1);
  }
  console.log(`${check.name} ok`);
}
