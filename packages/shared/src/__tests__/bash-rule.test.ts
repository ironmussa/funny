import { describe, expect, test } from 'bun:test';

import { bashRuleAllows, bashRulePattern, isSimpleCommand } from '../bash-rule.js';

describe('an allow rule for a program', () => {
  test.each([
    'git',
    'git status',
    'git log --format="%h; %s"',
    "git commit -m 'a && b'",
    'git status 2>&1',
    'git fetch 2>/dev/null',
    'git show HEAD\\;x',
  ])('covers %s', (command) => {
    expect(bashRuleAllows('git', command)).toBe(true);
  });

  test.each([
    'git status; touch other',
    'git status && rm -rf x',
    'git status | sh',
    'git status & rm x',
    'git status\nrm x',
    'git log $(rm x)',
    'git log "$(rm x)"',
    'git log `rm x`',
    'git log "`rm x`"',
    'git diff > /etc/x',
    'git diff >/dev/nullx',
    'git diff <(rm x)',
    "git log $'\\'; rm x'",
    "git log 'open",
    'gitx status',
    'git-evil',
    'rm x',
    '',
  ])('does not cover %j', (command) => {
    expect(bashRuleAllows('git', command)).toBe(false);
  });
});

describe('the pattern an approval saves', () => {
  test('is the program of a simple command', () => {
    expect(bashRulePattern('npm test -- --watch')).toBe('npm');
    expect(bashRulePattern('./scripts/x.sh a')).toBe('./scripts/x.sh');
    expect(bashRulePattern('  ')).toBeNull();
    expect(bashRulePattern(undefined)).toBeNull();
  });

  // Its first word would allow any command.
  test.each(['sudo rm a', 'bash -c "ls"', '/usr/bin/env ls', 'FOO=1 ls', 'git status; ls', '$X a'])(
    'is the whole of %s, which covers only itself',
    (command) => {
      const pattern = bashRulePattern(command);
      expect(pattern).toBe(command);
      expect(bashRuleAllows(command, command)).toBe(true);
      expect(bashRuleAllows(command, `${command} extra`)).toBe(false);
    },
  );

  test('a rule saved before with only a launcher covers nothing else', () => {
    expect(bashRuleAllows('bash', 'bash -c "rm x"')).toBe(false);
  });

  test('a longer prefix covers its arguments', () => {
    expect(bashRuleAllows('git status', 'git status -s')).toBe(true);
    expect(bashRuleAllows('git status', 'git push')).toBe(false);
  });
});

test('a trailing backslash and an empty command are simple', () => {
  expect(isSimpleCommand('ls \\')).toBe(true);
  expect(isSimpleCommand('')).toBe(true);
});
