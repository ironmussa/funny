// Fails when a change writes a large copy of code the repository already has.
// `fallow audit` only warns about a new duplicate (exit 0), so on its own it
// never stops one. This reads the same audit as JSON and decides:
//
//   blocks  the change wrote MAX_COPIED_LINES or more lines of one copy, and at
//           least two copies are product code
//   warns   the change wrote most of a smaller copy, a copy in tests, or a copy
//           between files that mirror each other on purpose (MIRRORS)
//   silent  the change only touched a duplicate that was already there. fallow
//           calls it new when both copies are edited in step, which is the
//           right way to fix a bug in one, so the lines written decide. A line
//           the same change deletes elsewhere was moved, not written
//
//   bun scripts/fallow-dupes.ts --base <ref>          a branch (pre-push, CI)
//   bun scripts/fallow-dupes.ts --diff-file <path>    a diff (pre-commit)
//
// To accept a duplicate, see the message it prints. Exits 1 when it blocks and
// 2 when the check itself could not run.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import type { FallowFinding } from './lib/fallow-report';

export const MAX_COPIED_LINES = 20;

/** Copies nobody has to extract: tests, stories, fixtures and generated files. */
export const NOT_PRODUCT_CODE =
  /(^|\/)(__tests__|__mocks__|tests?|e2e|fixtures|type-tests)\/|\.(test|spec|stories)\.[a-z]+$|^packages\/evflow\/plugin\/bundle\.cjs$/;

/** Files that repeat each other by design: every table exists in both dialects. */
const MIRRORS = [/^packages\/shared\/src\/db\/schema(\.sqlite|\.pg|-sqlite\/[^/]+)\.ts$/];

/** The details of a `code-duplication` finding of fallow's JSON (the fields read here). */
export interface CloneGroup {
  fingerprint: string;
  line_count: number;
  introduced?: boolean;
  instances: { file: string; start_line: number; end_line: number }[];
}

/** The clone groups among the findings of a duplication report. */
export function cloneGroups(findings: readonly FallowFinding<CloneGroup>[]): CloneGroup[] {
  return findings.flatMap(({ rule, details }) => (rule === 'code-duplication' ? [details] : []));
}

interface AuditReport {
  duplication?: { findings?: FallowFinding<CloneGroup>[] };
}

/** The lines a change writes, by file (numbers in the new version). */
export type WrittenLines = Map<string, Set<number>>;

export interface JudgedDuplicate {
  group: CloneGroup;
  /** The most lines of one copy that the change wrote. */
  written: number;
}

export interface Judgement {
  blocking: JudgedDuplicate[];
  warnings: JudgedDuplicate[];
}

interface DiffLine {
  file: string;
  /** Its number in the new version of the file; a deleted line has none. */
  line?: number;
  text: string;
}

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** A hunk's old line count, first new line and new line count; a count left out is 1. */
const hunkCounts = ([, oldCount = '1', start, newCount = '1']: RegExpExecArray) =>
  [Number(oldCount), Number(start), Number(newCount)] as const;

/** The file a `+++ b/…` header names. */
const headerFile = (row: string) => row.slice(4).replace(/\t$/, '').replace(/^b\//, '');

/** The added and deleted lines of a unified diff, with any number of context lines. */
function* changedLines(diff: string): Generator<DiffLine> {
  let file = '';
  let line = 0;
  // Lines left in the hunk: inside one, `+++ x` is an added line, not a header.
  let oldLeft = 0;
  let newLeft = 0;
  for (const row of diff.split('\n')) {
    if (oldLeft + newLeft === 0) {
      const hunk = HUNK.exec(row);
      if (hunk) [oldLeft, line, newLeft] = hunkCounts(hunk);
      else if (row.startsWith('+++ ')) file = headerFile(row);
    } else if (row.startsWith('-')) {
      yield { file, text: row.slice(1).trim() };
      oldLeft -= 1;
    } else if (row.startsWith('+')) {
      yield { file, line, text: row.slice(1).trim() };
      line += 1;
      newLeft -= 1;
    } else if (!row.startsWith('\\')) {
      line += 1;
      oldLeft -= 1;
      newLeft -= 1;
    }
  }
}

/**
 * The lines a diff adds, by file. A line whose text the diff also deletes was
 * moved, so it is left out.
 */
export function writtenLines(diff: string): WrittenLines {
  const changed = [...changedLines(diff)];
  const deleted = new Map<string, number>();
  for (const { line, text } of changed) {
    if (line === undefined) deleted.set(text, (deleted.get(text) ?? 0) + 1);
  }
  const written: WrittenLines = new Map();
  for (const { file, line, text } of changed) {
    if (line === undefined) continue;
    const left = deleted.get(text) ?? 0;
    if (left > 0) {
      deleted.set(text, left - 1);
      continue;
    }
    written.set(file, (written.get(file) ?? new Set()).add(line));
  }
  return written;
}

function linesWrittenIn(instance: CloneGroup['instances'][number], written: WrittenLines): number {
  const lines = written.get(instance.file);
  if (!lines) return 0;
  let count = 0;
  for (let line = instance.start_line; line <= instance.end_line; line += 1) {
    if (lines.has(line)) count += 1;
  }
  return count;
}

/** Whether two or more of its copies are product code that nothing keeps apart. */
export function mustBeShared(group: CloneGroup): boolean {
  const files = group.instances.map((instance) => instance.file);
  if (MIRRORS.some((mirror) => files.every((file) => mirror.test(file)))) return false;
  return files.filter((file) => !NOT_PRODUCT_CODE.test(file)).length >= 2;
}

/** Decides which new duplicates block the change and which are only shown. */
export function judgeDuplicates(groups: CloneGroup[], written: WrittenLines): Judgement {
  const blocking: JudgedDuplicate[] = [];
  const warnings: JudgedDuplicate[] = [];
  for (const group of groups) {
    if (!group.introduced) continue;
    const most = Math.max(...group.instances.map((instance) => linesWrittenIn(instance, written)));
    const judged = { group, written: most };
    if (most >= MAX_COPIED_LINES && mustBeShared(group)) blocking.push(judged);
    else if (most * 2 >= group.line_count) warnings.push(judged);
  }
  return { blocking, warnings };
}

function describe({ group, written }: JudgedDuplicate): string {
  const places = group.instances.map(
    (instance) => `    ${instance.file}:${instance.start_line}-${instance.end_line}`,
  );
  return [
    `  ${group.line_count} lines, ${written} written by this change (${group.fingerprint})`,
    ...places,
  ].join('\n');
}

class CheckError extends Error {}

function run(command: string, args: string[], okStatuses: number[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new CheckError(`${command}: ${result.error.message}`);
  if (result.status === null || !okStatuses.includes(result.status)) {
    throw new CheckError(
      `${command} exited ${result.status}: ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
    );
  }
  return result.stdout;
}

function readDiff(mode: string, value: string): string {
  if (mode === '--diff-file') return readFileSync(value, 'utf8');
  const base = run('git', ['merge-base', value, 'HEAD'], [0]).trim();
  const format = ['--unified=0', '--no-ext-diff', '--no-color', '--src-prefix=a/'];
  return run(
    'git',
    ['-c', 'core.quotePath=false', 'diff', ...format, '--dst-prefix=b/', base],
    [0],
  );
}

function main(args: string[]): number {
  const [mode, value] = args;
  if ((mode !== '--base' && mode !== '--diff-file') || !value) {
    throw new CheckError('usage: fallow-dupes.ts --base <ref> | --diff-file <path>');
  }
  const audit = run(
    './node_modules/.bin/fallow',
    ['audit', '--only-analyses', 'duplication', '--format', 'json', '--quiet', mode, value],
    [0, 1],
  );
  const report: AuditReport = JSON.parse(audit);
  const findings = report.duplication?.findings;
  if (!findings) throw new CheckError('the report of fallow audit has no duplication.findings');
  const { blocking, warnings } = judgeDuplicates(
    cloneGroups(findings),
    writtenLines(readDiff(mode, value)),
  );

  if (warnings.length > 0) {
    console.error('fallow-dupes: new duplicated code (a warning, it does not block):');
    console.error(warnings.map(describe).join('\n'));
  }
  if (blocking.length === 0) return 0;
  console.error(
    `fallow-dupes: this change copies ${MAX_COPIED_LINES} or more lines that already exist:`,
  );
  console.error(blocking.map(describe).join('\n'));
  console.error(
    [
      'Extract the shared code and use it from each place. If the copies must stay apart, put',
      '  // fallow-ignore-start code-duplication -- <reason>',
      '  // fallow-ignore-end code-duplication',
      'around the new copy.',
    ].join('\n'),
  );
  return 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`fallow-dupes: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
