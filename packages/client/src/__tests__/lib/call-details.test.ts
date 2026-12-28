import { describe, expect, test } from 'bun:test';

import {
  bashDescription,
  bashFields,
  isAgentWorded,
  readRange,
  subagentFields,
} from '@/components/tool-cards/call-details';

describe('bashDescription', () => {
  test.each([
    ['Claude', { command: 'ls', description: 'List files' }, 'List files'],
    ['Codex, which sends none', { command: "/bin/bash -lc 'ls -la'" }, null],
    [
      "Antigravity's summary",
      { command: 'gh pr list', description: 'gh pr list', toolSummary: 'List pull requests' },
      'List pull requests',
    ],
    [
      "Gemini's title",
      { command: 'ls -la', description: 'ls -la [current working directory /x] (List files)' },
      null,
    ],
    ['a blank description', { command: 'ls', description: '  ' }, null],
  ])('%s', (_, parsed, expected) => {
    expect(bashDescription(parsed)).toBe(expected);
  });
});

test.each(['run_in_background', 'is_background', 'IsDaemon'])(
  '%s marks a command as in the background',
  (key) => {
    expect(bashFields({ command: 'x', [key]: true })).toEqual([
      { name: 'run_in_background', value: 'true' },
    ]);
    expect(bashFields({ command: 'x', [key]: false })).toEqual([]);
  },
);

test('subagentFields reads the kind each provider names', () => {
  expect(subagentFields({ subagent_type: 'Explore', model: 'haiku' })).toEqual([
    { name: 'subagent_type', value: 'Explore' },
    { name: 'model', value: 'haiku' },
  ]);
  expect(subagentFields({ TypeName: 'research' })).toEqual([
    { name: 'subagent_type', value: 'research' },
  ]);
});

describe('readRange', () => {
  test.each([
    ['the whole file', { file_path: 'a' }, null],
    ['offset and limit', { offset: 200, limit: 50 }, { unit: 'lines', range: '200–249' }],
    ['only a limit', { limit: 80 }, { unit: 'lines', range: '1–80' }],
    ['only an offset', { offset: 200 }, { unit: 'lines', range: '200–' }],
    ['Antigravity lines', { StartLine: 1, EndLine: 80 }, { unit: 'lines', range: '1–80' }],
    ['PDF pages', { pages: '1-5' }, { unit: 'pages', range: '1-5' }],
  ] as const)('%s', (_, parsed, expected) => {
    expect(readRange(parsed)).toEqual(expected);
  });
});

test('isAgentWorded tells a sentence from an input value', () => {
  expect(isAgentWorded('Monitor', { description: 'Watch the run' })).toBe(true);
  expect(isAgentWorded('Monitor', { command: 'tail -f x' })).toBe(false);
  expect(isAgentWorded('Tool', { description: 'Run manage_task' })).toBe(false);
  expect(isAgentWorded('Grep', { pattern: 'foo' })).toBe(false);
});
