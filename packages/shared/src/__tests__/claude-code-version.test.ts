import { describe, expect, test } from 'bun:test';

import {
  CLAUDE_CODE_MIN_VERSION,
  CLAUDE_CODE_PINNED_VERSION,
  claudeCodeVersionMeets,
  compareClaudeCodeVersions,
  parseClaudeCodeVersion,
} from '../claude-code-version.js';

describe('parseClaudeCodeVersion', () => {
  test('reads what `claude --version` prints', () => {
    expect(parseClaudeCodeVersion('2.1.322 (Claude Code)\n')).toBe('2.1.322');
  });

  test('reads a bare version', () => {
    expect(parseClaudeCodeVersion('2.1.322')).toBe('2.1.322');
  });

  test('answers null for output with no version', () => {
    expect(parseClaudeCodeVersion('command not found')).toBeNull();
    expect(parseClaudeCodeVersion('')).toBeNull();
  });
});

describe('compareClaudeCodeVersions', () => {
  test('orders by each part as a number, not as text', () => {
    expect(compareClaudeCodeVersions('2.1.99', '2.1.322')).toBeLessThan(0);
    expect(compareClaudeCodeVersions('2.2.0', '2.1.322')).toBeGreaterThan(0);
    expect(compareClaudeCodeVersions('3.0.0', '2.9.999')).toBeGreaterThan(0);
    expect(compareClaudeCodeVersions('2.1.322', '2.1.322')).toBe(0);
  });

  test('meets is at or above', () => {
    expect(claudeCodeVersionMeets('2.1.322', '2.1.322')).toBe(true);
    expect(claudeCodeVersionMeets('2.1.321', '2.1.322')).toBe(false);
    expect(claudeCodeVersionMeets('2.1.400', '2.1.322')).toBe(true);
  });
});

describe('the versions funny names', () => {
  test('are versions', () => {
    expect(parseClaudeCodeVersion(CLAUDE_CODE_PINNED_VERSION)).toBe(CLAUDE_CODE_PINNED_VERSION);
    expect(parseClaudeCodeVersion(CLAUDE_CODE_MIN_VERSION)).toBe(CLAUDE_CODE_MIN_VERSION);
  });

  test('the pinned version meets the minimum', () => {
    expect(claudeCodeVersionMeets(CLAUDE_CODE_PINNED_VERSION, CLAUDE_CODE_MIN_VERSION)).toBe(true);
  });
});
