/**
 * @domain subdomain: Agent Checks
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which package owns a scoped test run, and which tool that package tests with.
 * A workspace root often has a test tool of its own (Playwright for E2E) that
 * cannot run a package's unit tests, so a scope is matched to the package it
 * is in, and the package's own `test` script says the tool.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { classifyCheckCommand, shellWords, unquoted, type CheckTool } from '@funny/shared/checks';

/** The tools a package's `test` script can name that take paths as their scope. */
const SCOPED_TOOLS: CheckTool[] = ['vitest', 'jest', 'playwright', 'bun-test', 'node-test'];

/** The tool a `test` script runs directly, or null for a script of the project's own. */
export function declaredTestTool(script: string | undefined): CheckTool | null {
  const check = script ? classifyCheckCommand(script) : null;
  return check?.plain && SCOPED_TOOLS.includes(check.tool) ? check.tool : null;
}

/**
 * `bun test` with the flags of the package's script: `--parallel` / `--isolate`
 * keep module mocks from leaking between files, in a scoped run too. A script
 * that names its own paths or sets variables is not reused.
 */
export function bunTestCommand(script: string | undefined): string {
  const body = script?.trim() ?? '';
  return /^bun test(\s+--[\w-]+(=[\w./-]+|\s+\d+)?)*$/.test(body) ? body : 'bun test';
}

/** What a scoped run of the project's `node --test` script keeps from it. */
export interface NodeTestScript {
  /** The command without its files: `NODE_ENV=test node --import tsx --test`. */
  command: string;
  /** The files it names, quoted as in the script. */
  files: string[];
}

/**
 * The parts of a `node --test` script, so a scoped run keeps its options (a
 * loader, a setup file) and a filtered one its files too. A script that changes
 * directory is not reused: the scope is not relative to that one.
 */
export function nodeTestScript(script: string | undefined): NodeTestScript {
  const check = script ? classifyCheckCommand(script) : null;
  if (!script || check?.tool !== 'node-test' || !check.plain || check.cwd)
    return { command: 'node --test', files: [] };
  const isFile = (word: string) => check.scope.includes(unquoted(word));
  const words = shellWords(script).filter((word) => word !== '2>&1');
  return {
    command: words.filter((word) => !isFile(word)).join(' '),
    files: words.filter(isFile),
  };
}

/** The part of a scope before its first glob, as a path that may exist. */
function literalPath(cwd: string, scope: string): string {
  const glob = scope.search(/[*?[{]/);
  return resolve(cwd, glob === -1 ? scope : dirname(`${scope.slice(0, glob)}x`));
}

/** The nearest directory with a package.json, from an existing path up to (not including) `cwd`. */
function owningPackage(cwd: string, scope: string): string | null {
  const path = literalPath(cwd, scope);
  if (!existsSync(path)) return null;
  let dir = statSync(path).isDirectory() ? path : dirname(path);
  while (dir.startsWith(cwd + sep)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    dir = dirname(dir);
  }
  return null;
}

/** The packages below `cwd` the scopes are in; null stands for `cwd` itself (or a bare pattern). */
export function owningPackages(cwd: string, scope: string[]): (string | null)[] {
  const root = resolve(cwd);
  return [...new Set(scope.map((entry) => owningPackage(root, entry)))];
}

/** Scopes given from `cwd`, as seen from `dir`; the package itself is no scope. */
export function scopeFrom(cwd: string, dir: string, scope: string[]): string[] {
  return scope.flatMap((entry) => {
    const path = relative(dir, resolve(cwd, entry));
    return path ? [path] : [];
  });
}

/** Whether a scoped file is a `bun test` file, whatever tools the project has. */
export function importsBunTest(cwd: string, scope: string[]): boolean {
  return scope.some((entry) => {
    const path = resolve(cwd, entry);
    if (!existsSync(path) || !statSync(path).isFile()) return false;
    return /from\s+['"]bun:test['"]/.test(readFileSync(path, 'utf8'));
  });
}
