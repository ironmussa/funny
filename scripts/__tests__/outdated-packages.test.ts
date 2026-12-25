import { describe, expect, test } from 'bun:test';

import { outdatedFinding } from '../outdated-packages';

const table = (...rows: string[]) =>
  [
    'bun outdated v1.5.0 (9749a871a)',
    '|-----|',
    '| Package | Current | Update | Latest | Workspace |',
    ...rows.flatMap((row) => ['|-----|', row]),
  ].join('\n');

const hono = '| hono | 4.13.18 | 4.13.28 | 5.0.5 | @ironmussa/funny |';
const zod = '| zod (dev) | 4.6.6 | 4.6.7 | 4.6.7 | @funny/api |';

describe('the outdated packages as one finding', () => {
  test('names what may break and counts the rest', () => {
    expect(JSON.parse(outdatedFinding(table(hono, zod), '2026-12') ?? '')).toEqual({
      id: 'outdated-packages-2026-12',
      mayBreak: 1,
      otherUpdates: 1,
      breaking: ['hono 4.13.18 -> 5.0.5'],
    });
  });

  test('a package of several workspaces counts once', () => {
    const again = hono.replace('@ironmussa/funny', '@funny/server');
    expect(JSON.parse(outdatedFinding(table(hono, again), '2026-12') ?? '').mayBreak).toBe(1);
  });

  test('below 1.0 a new minor may break, and an older latest is no update', () => {
    const grammar = '| web-tree-sitter | 0.20.8 | 0.20.8 | 0.26.1 | a |';
    const alpha = '| vitepress (dev) | 2.0.0-alpha.18 | 2.0.0-alpha.18 | 1.6.4 | a |';
    expect(JSON.parse(outdatedFinding(table(grammar, alpha), '2026-12') ?? '')).toMatchObject({
      breaking: ['web-tree-sitter 0.20.8 -> 0.26.1'],
      otherUpdates: 0,
    });
  });

  test('nothing outdated is no finding', () => {
    expect(outdatedFinding('bun outdated v1.5.0 (9749a871a)\n', '2026-12')).toBeNull();
  });

  test('a long list fits in what funny keeps of a finding, with its true count', () => {
    const rows = Array.from(
      { length: 300 },
      (_, i) => `| package-${i} | 1.0.0 | 1.0.0 | 2.0.0 | a |`,
    );
    const line = outdatedFinding(table(...rows), '2026-12') ?? '';
    expect(line.length).toBeLessThan(3_500);
    expect(JSON.parse(line).mayBreak).toBe(300);
  });
});
