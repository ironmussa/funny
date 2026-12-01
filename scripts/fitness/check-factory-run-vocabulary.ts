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
 * (it builds runs the way the server does). Exits non-zero on violation; the
 * fixtures are in `check-factory-run-vocabulary.test.ts`.
 */

import { join } from 'node:path';

import { scanSources, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SCANNED = ['packages/client/src'];
const EXEMPT = new Set(['packages/client/src/data/factory/testing.ts']);
const EXCLUDED_FILES = /\.(test|spec|stories)\.tsx?$/;
const ALLOW = 'factory-vocabulary-allow:';

const FAILURE_REASON_READ = /\??\.failureReason\b/g;
/** A state set's type, then a literal list of quoted strings as its initializer. */
const LITERAL_STATE_SET =
  /(?:Set<\s*(?:FactoryRun\[\s*'state'\s*\]|FactoryRunState)\s*>[^=;]*=\s*new Set|new Set<\s*(?:FactoryRun\[\s*'state'\s*\]|FactoryRunState)\s*>)\s*\(\s*\[\s*['"]/g;

function lineOf(code: string, index: number): number {
  return code.slice(0, index).split('\n').length;
}

/** Whether the original line `line` (1-based) or the one above carries the allow marker. */
function allowed(lines: string[], line: number): boolean {
  return [lines[line - 1], lines[line - 2]].some((text) => text?.includes(ALLOW));
}

/** Each read of `.failureReason` in comment-free `code`. */
function failureReasonReads(file: string, code: string): string[] {
  return [...code.matchAll(FAILURE_REASON_READ)].map(
    (match) =>
      `${file}:${lineOf(code, match.index ?? 0)}: reads \`.failureReason\`; read the run's decoded \`reason\` (its kinds are worded in lib/factory-run-labels.ts)`,
  );
}

/** Each literal set of run states in comment-free `code` that its source lines do not mark as allowed. */
function literalStateSets(file: string, code: string, lines: string[]): string[] {
  return [...code.matchAll(LITERAL_STATE_SET)].flatMap((match) => {
    const line = lineOf(code, match.index ?? 0);
    return allowed(lines, line)
      ? []
      : [
          `${file}:${line}: a set of run states written as literals; derive it from @funny/shared/contracts/factory (or mark a layout choice with \`// ${ALLOW} <reason>\`)`,
        ];
  });
}

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (EXEMPT.has(file)) return [];
  const code = stripComments(source);
  return [...failureReasonReads(file, code), ...literalStateSets(file, code, source.split('\n'))];
}

if (import.meta.main) {
  const violations = scanSources(ROOT, SCANNED, EXCLUDED_FILES, classify);
  if (violations.length > 0) {
    console.error(
      `factory run vocabulary: ${violations.length} violation(s)\n${violations.join('\n')}`,
    );
    process.exit(1);
  }
  console.log('factory run vocabulary: ok');
}
