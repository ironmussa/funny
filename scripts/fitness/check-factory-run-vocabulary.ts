#!/usr/bin/env bun
/**
 * Fitness function: the client words a factory run, it does not decide it
 * again (openspec factory-run-vocabulary).
 *
 * What a run's state means, why it stopped and which controls it offers come
 * from `@funny/shared/contracts/factory-run-vocabulary` and from the run the
 * server sends (`reason`, `controls`). This fails, in `packages/client/src`, on:
 *
 * - a read of `.failureReason`: read the decoded `reason` instead, whose kinds
 *   the wording tables must all cover;
 * - a set of run states written out as string literals
 *   (`new Set<FactoryRun['state']>(['failed', …])`, or a `ReadonlySet<FactoryRun['state']>`
 *   / `Set<FactoryRunState>` built from a literal list): derive it from the
 *   contract's table. A set that is a layout choice, not a meaning of the
 *   states, carries `factory-vocabulary-allow: <reason>` on its line or the line above.
 *
 * Tests, stories and `__tests__` are exempt, and so is `data/factory/testing.ts`
 * (it builds runs the way the server does). Exits non-zero on violation;
 * `--self-test` checks the fixtures.
 */

import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { walkSources } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SCANNED = ['packages/client/src'];
const EXEMPT = new Set(['packages/client/src/data/factory/testing.ts']);
const EXCLUDED_FILES = /\.(test|spec|stories)\.tsx?$/;
const ALLOW = 'factory-vocabulary-allow:';

const FAILURE_REASON_READ = /\??\.failureReason\b/g;
/** A state set's type, then a literal list of quoted strings as its initializer. */
const LITERAL_STATE_SET =
  /(?:Set<\s*(?:FactoryRun\[\s*'state'\s*\]|FactoryRunState)\s*>[^=;]*=\s*new Set|new Set<\s*(?:FactoryRun\[\s*'state'\s*\]|FactoryRunState)\s*>)\s*\(\s*\[\s*['"]/g;

function stripComments(source: string): string {
  // Keep line count: blank out the comment text, not the newlines.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (c, lead: string) => lead + ' '.repeat(c.length - lead.length));
}

function lineOf(code: string, index: number): number {
  return code.slice(0, index).split('\n').length;
}

/** Whether the original line `line` (1-based) or the one above carries the allow marker. */
function allowed(lines: string[], line: number): boolean {
  return [lines[line - 1], lines[line - 2]].some((text) => text?.includes(ALLOW));
}

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (EXEMPT.has(file)) return [];
  const code = stripComments(source);
  const lines = source.split('\n');
  const violations: string[] = [];
  for (const match of code.matchAll(FAILURE_REASON_READ)) {
    const line = lineOf(code, match.index ?? 0);
    violations.push(
      `${file}:${line}: reads \`.failureReason\`; read the run's decoded \`reason\` (its kinds are worded in lib/factory-run-labels.ts)`,
    );
  }
  for (const match of code.matchAll(LITERAL_STATE_SET)) {
    const line = lineOf(code, match.index ?? 0);
    if (allowed(lines, line)) continue;
    violations.push(
      `${file}:${line}: a set of run states written as literals; derive it from @funny/shared/contracts/factory (or mark a layout choice with \`// ${ALLOW} <reason>\`)`,
    );
  }
  return violations;
}

function runSelfTest(): void {
  const file = 'packages/client/src/lib/x.ts';
  const ok: Array<[string, string]> = [
    [file, 'if (run.reason?.kind === "high-risk") return;'],
    [file, '// run.failureReason used to be compared here'],
    [file, "type R = Pick<FactoryRun, 'reason'>;"],
    [file, "const S: ReadonlySet<FactoryRun['state']> = new Set(FACTORY_RUN_IN_FLIGHT_STATES);"],
    [
      file,
      "// factory-vocabulary-allow: a layout choice\nconst S: ReadonlySet<FactoryRun['state']> = new Set(['working']);",
    ],
    ['packages/client/src/data/factory/testing.ts', 'decode(run.failureReason)'],
    [file, "const T: ReadonlySet<ThreadStatus> = new Set(['running']);"],
  ];
  const bad: Array<[string, string]> = [
    [file, "if (run.failureReason === 'high risk') return;"],
    [file, 'const text = run?.failureReason ?? "";'],
    [file, "const S: ReadonlySet<FactoryRun['state']> = new Set(['merged', 'stopped']);"],
    [file, "const S = new Set<FactoryRun['state']>([\n  'failed',\n]);"],
    [file, "const S: Set<FactoryRunState> = new Set([\n  'failed',\n]);"],
  ];
  for (const [path, source] of ok) {
    const v = classify(path, source);
    if (v.length)
      throw new Error(`self-test: expected no violation for ${source}:\n${v.join('\n')}`);
  }
  for (const [path, source] of bad) {
    if (classify(path, source).length === 0) {
      throw new Error(`self-test: expected a violation for ${source}`);
    }
  }
  const [first] = classify(file, 'const a = 1;\n\nconst b = run.failureReason;');
  if (!first?.startsWith(`${file}:3:`)) throw new Error(`self-test: wrong line in ${first}`);
  console.log('factory run vocabulary self-test ok');
}

function main(): void {
  if (process.argv.includes('--self-test')) runSelfTest();
  const violations: string[] = [];
  for (const dir of SCANNED) {
    for (const abs of walkSources(join(ROOT, dir), EXCLUDED_FILES)) {
      const file = relative(ROOT, abs).split(sep).join('/');
      violations.push(...classify(file, readFileSync(abs, 'utf8')));
    }
  }
  if (violations.length > 0) {
    console.error(
      `factory run vocabulary: ${violations.length} violation(s)\n${violations.join('\n')}`,
    );
    process.exit(1);
  }
  console.log('factory run vocabulary: ok');
}

main();
