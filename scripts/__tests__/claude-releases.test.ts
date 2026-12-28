import { describe, expect, test } from 'bun:test';

import {
  behindFinding,
  modelsIn,
  newModelFindings,
  releasesIn,
  retiredIn,
  retiringFindings,
} from '../claude-releases';

const CHANGELOG = `# Changelog

## 2.1.12

- Added Claude Opus 5.6 (\`claude-opus-5-6\`), now the default
- Changed the color of the prompt

## 2.1.11

- Removed the \`--old\` flag from the SDK

## 2.1.10

- Fixed hooks
`;
const releases = releasesIn(CHANGELOG);
const NOW = Date.parse('2026-12-28T00:00:00Z');

describe('the pinned Claude Code', () => {
  test('is behind when a newer version has been out for two weeks', () => {
    const published = {
      created: '2025-01-01T00:00:00Z',
      '2.1.10': '2026-12-01T00:00:00Z',
      '2.1.11': '2026-12-10T00:00:00Z',
      '2.1.12': '2026-12-27T00:00:00Z',
    };
    expect(JSON.parse(behindFinding('2.1.10', published, releases, NOW) ?? '')).toEqual({
      id: 'claude-code-behind',
      pinned: '2.1.10',
      latest: '2.1.12',
      newerVersions: 2,
      behindSince: '2026-12-10',
      // Only what funny uses, and nothing of the pinned version.
      changes: ['2.1.11: Removed the `--old` flag from the SDK'],
    });
  });

  test('fits in what funny keeps of a finding, whatever it quotes', () => {
    const changes = Array.from({ length: 40 }, () => `Fixed hooks ${'"'.repeat(300)}`);
    const published = { '2.1.11': '2026-12-01T00:00:00Z' };
    const found = behindFinding('2.1.10', published, [{ version: '2.1.11', changes }], NOW) ?? '';
    expect(found.length).toBeLessThan(3_500);
    expect(JSON.parse(found).changes.length).toBeGreaterThan(0);
  });

  test('is not when the newer ones are recent, or there is none', () => {
    const published = { '2.1.10': '2026-12-01T00:00:00Z', '2.1.12': '2026-12-27T00:00:00Z' };
    expect(behindFinding('2.1.10', published, releases, NOW)).toBeUndefined();
    expect(behindFinding('2.1.12', published, releases, NOW)).toBeUndefined();
  });
});

describe('models', () => {
  test('reads the ids of the type of the SDK', () => {
    const declarations = `/** x */\nexport type Model = 'claude-opus-5-6' | 'claude-haiku-4-5-20251001' | (string & {});\n`;
    expect(modelsIn(declarations)).toEqual(['claude-opus-5-6', 'claude-haiku-4-5-20251001']);
    expect(modelsIn('export type Other = 1;')).toEqual([]);
  });

  test('only the newest of a family is new, with the version that added it', () => {
    const published = ['claude-opus-5-6', 'claude-opus-5-5', 'claude-haiku-4-5', 'claude-lyric-1'];
    const registered = ['claude-opus-5[1m]', 'claude-haiku-4-5-20251001'];
    const found = newModelFindings(published, registered, releases).map((line) => JSON.parse(line));
    expect(found).toEqual([
      {
        id: 'new-model:claude-opus-5-6',
        newestInRegistry: 'claude-opus-5[1m]',
        addedInClaudeCode: '2.1.12',
        changelog: 'Added Claude Opus 5.6 (`claude-opus-5-6`), now the default',
      },
      { id: 'new-model:claude-lyric-1', newestInRegistry: null, addedInClaudeCode: null },
    ]);
  });

  test('a registered model with an end date', () => {
    const retired = retiredIn(
      `export const DEPRECATED_MODELS = {\n  'claude-opus-4-5': 'January 22nd, 2027',\n};`,
    );
    expect(retiringFindings(retired, ['claude-opus-4-5[1m]', 'claude-opus-5'])).toEqual([
      '{"id":"model-retires:claude-opus-4-5[1m]","ends":"January 22nd, 2027"}',
    ]);
  });
});
