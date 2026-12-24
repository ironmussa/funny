import { describe, expect, test } from 'vitest';

import { getCallHeaderCode } from '@/components/tool-cards/header-code';

describe('getCallHeaderCode', () => {
  test.each([
    ['a command, whole', 'Bash', { command: 'ls;\npwd' }, { code: 'ls;\npwd', language: 'bash' }],
    [
      'a command without its shell wrapper',
      'Bash',
      { command: "/bin/bash -lc 'ls; pwd'" },
      { code: 'ls; pwd', language: 'bash' },
    ],
    [
      'an MCP command',
      'mcp__funny__funny_run_command',
      { command: 'bun test' },
      { code: 'bun test', language: 'bash' },
    ],
    ['nothing for a path', 'Read', { file_path: '/a.ts' }, null],
  ])('gives %s', (_what, name, input, expected) => {
    expect(getCallHeaderCode({ name, input })).toEqual(expected);
  });
});
