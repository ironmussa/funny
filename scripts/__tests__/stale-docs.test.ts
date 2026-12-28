import { describe, expect, test } from 'bun:test';

import { missingKind, type Repository, shortPath, staleFindings } from '../stale-docs';

const files = ['packages/server/src/lib/auth.ts', 'packages/client/src/lib/x.ts', 'docs/a.md'];
const code = `writeFile('state.json'); export function startAgent() {} process.env.FUNNY_PORT`;
const repository: Repository = {
  ...{
    code,
    words: new Set(code.match(/[A-Za-z_]\w*/g)),
    scripts: new Set(['lint', 'dev:server']),
  },
  paths: new Set([...files, 'packages/server/src/lib', 'docs']),
  shortPaths: files.map((file) => `/${shortPath(file)}`),
  names: new Set(['auth.ts', 'x.ts', 'a.md']),
};

describe('a name between backticks', () => {
  test.each([
    'packages/server/src/lib/',
    'server/lib/auth.ts',
    'server/src/lib/auth.ts',
    'lib/auth.ts',
    '@/lib/x.ts',
    'auth.ts',
    // Not a file of the repository, but the code writes it.
    'state.json',
    'startAgent()',
    'FUNNY_PORT',
    // Words, commands and values: nothing to look for.
    'worktree',
    'git push --force',
    'Settings',
  ])('is there, or is no name: %s', (name) => {
    expect(missingKind(name, repository)).toBeUndefined();
  });

  test.each([
    ['packages/server/src/gone.ts', 'path'],
    ['runtime/lib/auth.ts', 'path'],
    ['gone.ts', 'file'],
    ['stopAgent()', 'symbol'],
    ['ThreadRunner', 'symbol'],
    ['FUNNY_GONE', 'symbol'],
  ] as const)('is gone: %s', (name, kind) => {
    expect(missingKind(name, repository)).toBe(kind);
  });
});

test('one finding per name, with its lines; a block has only its commands read', () => {
  const text = [
    'Call `stopAgent` or `startAgent`.',
    '```bash',
    'bun run dev:server && bun run gone',
    'echo `stopAgent`',
    '```',
    'Then `stopAgent` again, and bun run lint.',
  ].join('\n');
  expect(staleFindings('docs/a.md', text, repository).map((line) => JSON.parse(line))).toEqual([
    { id: 'stale-doc:docs/a.md:stopAgent', kind: 'symbol', lines: [1, 6] },
    { id: 'stale-doc:docs/a.md:bun run gone', kind: 'command', lines: [3] },
  ]);
});
