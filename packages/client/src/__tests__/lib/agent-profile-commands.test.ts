import { describe, expect, test } from 'bun:test';

import {
  buildClaudeLoginCommand,
  defaultProfileConfigDir,
  preferredLoginShell,
} from '@/lib/agent-profile-commands';

describe('defaultProfileConfigDir', () => {
  test.each([
    ['goliiive', '~/.claude-goliiive'],
    ['Work Claude', '~/.claude-work-claude'],
    ['  Café  Ñandú! ', '~/.claude-cafe-nandu'],
    ['   ', ''],
  ])('%p → %p', (name, expected) => {
    expect(defaultProfileConfigDir(name)).toBe(expected);
  });
});

describe('buildClaudeLoginCommand', () => {
  test.each<[string, 'posix' | 'powershell' | 'cmd', string]>([
    ['~/.claude-work', 'posix', 'CLAUDE_CONFIG_DIR=~/.claude-work claude auth login'],
    ['~/Claude Work', 'posix', "CLAUDE_CONFIG_DIR=~/'Claude Work' claude auth login"],
    ["/opt/it's", 'posix', "CLAUDE_CONFIG_DIR='/opt/it'\\''s' claude auth login"],
    [
      '~/.claude-work',
      'powershell',
      '$env:CLAUDE_CONFIG_DIR = "$HOME\\.claude-work"; claude auth login',
    ],
    ['D:\\claude', 'powershell', '$env:CLAUDE_CONFIG_DIR = "D:\\claude"; claude auth login'],
    [
      '~/.claude-work',
      'cmd',
      'set "CLAUDE_CONFIG_DIR=%USERPROFILE%\\.claude-work" && claude auth login',
    ],
    ['', 'posix', 'CLAUDE_CONFIG_DIR=<config-dir> claude auth login'],
  ])('%p in %p', (dir, shell, expected) => {
    expect(buildClaudeLoginCommand(dir, shell)).toBe(expected);
  });
});

describe('preferredLoginShell', () => {
  test('follows the runner shells over the browser', () => {
    expect(preferredLoginShell([{ id: 'powershell' }, { id: 'git-bash' }], 'MacIntel')).toBe(
      'powershell',
    );
    expect(preferredLoginShell([{ id: 'bash' }], 'Win32')).toBe('posix');
  });

  test('falls back to the browser platform', () => {
    expect(preferredLoginShell([], 'Win32')).toBe('powershell');
    expect(preferredLoginShell([], 'MacIntel')).toBe('posix');
    expect(preferredLoginShell([], 'Linux x86_64')).toBe('posix');
  });
});
