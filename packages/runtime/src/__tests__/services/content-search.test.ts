import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  installedSearchEngines,
  NoSearchEngineError,
  ProcessContentSearch,
  type SearchEngine,
} from '../../services/content-search.js';

let root: string;
let bin: string;
let cwd: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'funny-content-search-'));
  bin = join(root, 'bin');
  cwd = join(root, 'project');
  mkdirSync(bin);
  mkdirSync(cwd);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, content: string | Buffer): void {
  mkdirSync(join(cwd, path, '..'), { recursive: true });
  writeFileSync(join(cwd, path), content);
}

function fakeEngine(name: string, script: string, timeoutMs?: number): SearchEngine {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return { name, path, timeoutMs };
}

const installed = installedSearchEngines();

// Runs with each engine this machine has: both must give the same answers.
describe.each(installed.map((engine) => [engine.name, engine] as const))(
  'with the real %s',
  (_name, engine) => {
    const search: ProcessContentSearch['search'] = (options) =>
      new ProcessContentSearch(cwd, () => [engine]).search(options);
    const paths = async (options: Parameters<typeof search>[0]) =>
      (await search(options)).files.map((file) => file.path);
    const count = async (options: Parameters<typeof search>[0]) =>
      (await search(options)).totalMatches;

    test('answers with paths, lines and UTF-8 byte ranges', async () => {
      write('b.txt', 'café hello\r\nhelloWorld\n');
      write('a.txt', 'hello\n');
      const result = await search({ query: 'hello', wholeWord: true });
      expect(result.files).toEqual([
        { path: 'a.txt', matches: [{ line: 1, text: 'hello', ranges: [{ start: 0, end: 5 }] }] },
        {
          path: 'b.txt',
          matches: [{ line: 1, text: 'café hello', ranges: [{ start: 6, end: 11 }] }],
        },
      ]);
      expect(result.truncated).toBe(false);
    });

    test('applies smart case, regex, include and exclude', async () => {
      write('a.ts', 'Hello\nhello(\nÉclair\n');
      write('a.md', 'hello\n');
      expect(await count({ query: 'hello' })).toBe(3);
      expect(await count({ query: 'éclair' })).toBe(1);
      expect(await count({ query: 'Hello' })).toBe(1);
      expect(await count({ query: 'hello', caseSensitive: true })).toBe(2);
      expect(await count({ query: 'hello(' })).toBe(1);
      expect(await count({ query: '^hello$', regex: true, caseSensitive: true })).toBe(1);
      expect(await count({ query: 'hello', include: '*.md, *.txt' })).toBe(1);
      expect(await count({ query: 'hello', exclude: '*.md' })).toBe(2);
      expect(await count({ query: '--nothing' })).toBe(0);
    });

    test('an include glob does not bring ignored files back', async () => {
      execFileSync('git', ['init', '-q', cwd]);
      write('.gitignore', '*.log\n!kept.log\nnode_modules/\nodd*/\n');
      for (const path of ['a.log', 'kept.log', 'src/b.log', 'src/c.txt', 'node_modules/d.txt']) {
        write(path, 'needle\n');
      }
      write('odd [x]{1}/e.txt', 'needle\n');
      const visible = ['kept.log', 'src/c.txt'];
      expect(await paths({ query: 'needle' })).toEqual(visible);
      expect(await paths({ query: 'needle', include: '*' })).toEqual(visible);
      expect(await paths({ query: 'needle', include: '*.log' })).toEqual(['kept.log']);
      expect(await paths({ query: 'needle', include: 'src/**' })).toEqual(['src/c.txt']);
    });

    test('skips dependency directories outside Git', async () => {
      write('a.txt', 'needle\n');
      write('sub/node_modules/b.txt', 'needle\n');
      expect(await paths({ query: 'needle' })).toEqual(['a.txt']);
      expect(await paths({ query: 'needle', include: '*.txt' })).toEqual(['a.txt']);
    });

    test('stops at the limit and says so', async () => {
      write('many.txt', 'bounded\n'.repeat(10_002));
      const capped = await search({ query: 'bounded' });
      expect(capped.totalMatches).toBe(1_000);
      expect(capped.files[0].matches).toHaveLength(1_000);
      expect(capped.truncated).toBe(true);
      const maximum = await search({ query: 'bounded', maxResults: 20_000 });
      expect(maximum.totalMatches).toBe(10_000);
    });

    test('keeps ranges on the right characters of a line that is not UTF-8', async () => {
      write('latin1.txt', Buffer.from('caf\xe9 hello\n', 'latin1'));
      const [{ text, ranges }] = (await search({ query: 'hello' })).files[0].matches;
      expect(Buffer.from(text).subarray(ranges[0].start, ranges[0].end).toString()).toBe('hello');
    });

    test('fails on an invalid expression', async () => {
      await expect(search({ query: '[', regex: true })).rejects.toThrow('exit 2');
    });
  },
);

describe.skipIf(process.platform === 'win32')('engine fallback', () => {
  const found = (path: string) =>
    JSON.stringify({
      type: 'match',
      data: {
        path: { text: `./${path}` },
        lines: { text: 'x' },
        line_number: 1,
        submatches: [{ start: 0, end: 1 }],
      },
    });
  const ripgrep = () => fakeEngine('rg', `echo '${found('from-rg')}'`);

  test.each([
    ['is not executable', () => ({ name: 'bgrep', path: join(bin, 'missing') })],
    ['crashes', () => fakeEngine('bgrep', 'kill -SEGV $$')],
    ['crashes after a match', () => fakeEngine('bgrep', `echo '${found('a')}'; kill -SEGV $$`)],
    ['refuses the query', () => fakeEngine('bgrep', 'echo unsupported >&2; exit 2')],
    ['hangs', () => fakeEngine('bgrep', 'exec sleep 30', 100)],
    ['answers nonsense', () => fakeEngine('bgrep', `echo '{"type":"match","data":{}}'`)],
  ])('ripgrep answers when bgrep %s', async (_case, bgrep) => {
    const search = new ProcessContentSearch(cwd, () => [bgrep(), ripgrep()]);
    const result = await search.search({ query: 'x' });
    expect(result.files.map((file) => file.path)).toEqual(['from-rg']);
    expect(search.engine).toBe('rg');
  });

  test('bgrep finding nothing is an answer, not a failure', async () => {
    const search = new ProcessContentSearch(cwd, () => [fakeEngine('bgrep', 'exit 1'), ripgrep()]);
    expect((await search.search({ query: 'x' })).totalMatches).toBe(0);
    expect(search.engine).toBe('bgrep');
  });

  test('keeps the matches of a search that could not read one file', async () => {
    const bgrep = fakeEngine('bgrep', `echo '${found('a')}'; echo denied >&2; exit 2`);
    const result = await new ProcessContentSearch(cwd, () => [bgrep]).search({ query: 'x' });
    expect(result.totalMatches).toBe(1);
  });

  test('disposal ends the running search without trying another engine', async () => {
    const search = new ProcessContentSearch(cwd, () => [
      fakeEngine('bgrep', 'exec sleep 30'),
      ripgrep(),
    ]);
    const pending = search.search({ query: 'x' });
    setTimeout(() => search.dispose(), 50);
    await expect(pending).rejects.toThrow();
    await expect(search.search({ query: 'x' })).rejects.toThrow();
  });

  test('prefers bgrep over ripgrep', () => {
    fakeEngine('rg', '');
    fakeEngine('bgrep', '');
    expect(installedSearchEngines(bin).map((engine) => engine.path)).toEqual([
      join(bin, 'bgrep'),
      join(bin, 'rg'),
    ]);
  });
});

test('says what to install when there is no engine', async () => {
  const search = new ProcessContentSearch(cwd, () => []);
  await expect(search.search({ query: 'x' })).rejects.toThrow(NoSearchEngineError);
});
