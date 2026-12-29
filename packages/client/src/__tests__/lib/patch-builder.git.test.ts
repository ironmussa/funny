/**
 * Git itself says whether a patch built from selected lines is right: applied to the
 * index, it leaves the file with exactly the selected changes.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as fc from 'fast-check';

import { buildPatchFromSelection, getChangeableIndices, parseRawDiff } from '@/lib/patch-builder';

const FILE = 'some file.txt';
let repo: string;

function git(args: string[], input = ''): { out: string; err: string; code: number } {
  const run = spawnSync('git', args, { cwd: repo, input, encoding: 'utf8' });
  return { out: run.stdout, err: run.stderr, code: run.status ?? -1 };
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'patch-builder-'));
  git(['init', '-q']);
  git(['config', 'core.autocrlf', 'false']);
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

/** Put `before` in the index and `after` in the folder; null is a file that is not there. */
function change(before: string | null, after: string | null) {
  git(['rm', '-qf', '--cached', '--ignore-unmatch', FILE]);
  if (before !== null) {
    writeFileSync(join(repo, FILE), before);
    git(['add', FILE]);
  }
  rmSync(join(repo, FILE), { force: true });
  if (after !== null) writeFileSync(join(repo, FILE), after);
}

const diffOf = (isNew: boolean, ...options: string[]) =>
  isNew
    ? git(['diff', '--no-index', ...options, '--', '/dev/null', FILE]).out
    : git(['diff', ...options, '--', FILE]).out;

/** The file with the selected changes only, read off the diff of the whole file. */
function expectedContent(fullDiff: string, picked: (nth: number) => boolean): string {
  let nth = 0;
  const kept = parseRawDiff(fullDiff).allLines.filter((line) => {
    if (line.type === 'ctx') return true;
    const selected = picked(nth++);
    return line.type === 'add' ? selected : !selected;
  });
  return kept.map((l, i) => l.text + (l.noNewline && i === kept.length - 1 ? '' : '\n')).join('');
}

/** Stage the changes `picked` says, and check what git then has in the index. */
function stage(before: string | null, after: string | null, picked: (nth: number) => boolean) {
  change(before, after);
  const parsed = parseRawDiff(diffOf(before === null));
  const changes = [...getChangeableIndices(parsed)];
  const selected = changes.filter((_, nth) => picked(nth));
  const patch = buildPatchFromSelection(parsed, new Set(selected));
  if (selected.length === 0) {
    expect(patch).toBe('');
    return;
  }
  const full = diffOf(before === null, '-U99999');
  // The arguments of `stagePatch` (core/git/stage.ts).
  const applied = git(['apply', '--cached', '--recount', '--allow-empty', '-'], patch);
  // git also warns there about the trailing whitespace of an added line.
  if (applied.code !== 0) throw new Error(`${applied.err}\n${patch}`);
  const staged = git(['show', `:${FILE}`]);
  if (after === null && selected.length === changes.length) expect(staged.code).not.toBe(0);
  else expect(staged.out).toBe(expectedContent(full, picked));
}

const text = fc
  .tuple(
    fc.array(fc.constantFrom('a', 'b', '', ' c', '-d', '+e', '\\ f', '@@ g', 'h\r'), {
      maxLength: 24,
    }),
    fc.boolean(),
  )
  .map(([lines, newline]) => lines.join('\n') + (newline && lines.length > 0 ? '\n' : ''));

describe('a patch of selected lines, applied by git', () => {
  test('leaves the index with the selected changes and nothing else', () => {
    const picks = fc
      .array(fc.boolean(), { minLength: 50, maxLength: 50 })
      .map((picked) => (nth: number) => picked[nth] ?? false);
    const before = fc.oneof(
      { weight: 5, arbitrary: text },
      { weight: 1, arbitrary: fc.constant(null) },
    );
    fc.assert(
      fc.property(before, fc.option(text, { freq: 5 }), picks, (old, now, picked) => {
        fc.pre(old !== null || now !== null);
        stage(old, now, picked);
      }),
      { numRuns: 50 },
    );
  }, 60_000);

  const all = () => true;
  const first = (nth: number) => nth === 0;
  const last = (nth: number) => nth > 0;
  test.each([
    ['a line after a last one without a newline', 'a\nb', 'a\nb\nc\n', (nth: number) => nth === 2],
    ['the newline that was missing', 'a', 'a\n', all],
    ['the newline that was taken away', 'a\n', 'a', all],
    ['the end of the file', 'a\nb\nc\n', 'a\nb\n', all],
    ['a part of a new file', null, 'a\nb', first],
    ['a part of a deleted file', 'a\nb\n', null, last],
    ['a deleted file', 'a\nb\n', null, all],
    ['an empty file', '', 'a\nb\n', last],
    ['far changes', `a\n${'x\n'.repeat(20)}b\n`, `A\nB\n${'x\n'.repeat(20)}c\n`, last],
  ])('%s', (_name, before, after, picked) => stage(before, after, picked));
});
