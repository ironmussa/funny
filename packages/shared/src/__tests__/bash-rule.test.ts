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
    'git fetch >/dev/null 2>&1',
    'git fetch >> /dev/null',
    'git fetch &>/dev/null',
    'git status >&2',
    'git show HEAD\\;x',
    // One argument: an escaped quote, a variable, a parenthesis, quoted literally.
    'git log "a \\" b; c"',
    'git log "$HOME (x)"',
    "git log '$(x) `x`'",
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
    'git log "open\\',
    // A second command right after an argument that is quoted or escaped.
    'git log "a"; rm x',
    'git show a\\ b; rm x',
    // A backslash escapes nothing in single quotes, but it does in $'…'.
    "git log 'a\\'; rm x '",
    "git log $'\\'' ; rm x #'",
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

  // Each runs the command in its arguments, so its name alone would allow any command.
  test.each([
    'sh',
    'bash',
    'zsh',
    'dash',
    'fish',
    'ksh',
    'eval',
    'exec',
    'source',
    '.',
    'command',
    'builtin',
    'env',
    'sudo',
    'doas',
    'su',
    'xargs',
    'nohup',
    'setsid',
    'time',
    'timeout',
    'nice',
    'ionice',
    'stdbuf',
    'watch',
    'ssh',
  ])('%s is never saved as a program', (launcher) => {
    expect(bashRulePattern(`${launcher} ls`)).toBe(`${launcher} ls`);
    expect(bashRuleAllows(launcher, `${launcher} rm x`)).toBe(false);
  });

  test('a rule saved before with only a launcher covers nothing else', () => {
    expect(bashRuleAllows('bash', 'bash -c "rm x"')).toBe(false);
  });

  test('a pattern that ends inside a quote covers only itself', () => {
    expect(bashRuleAllows('git log "a', 'git log "a')).toBe(true);
    expect(bashRuleAllows('git log "a', 'git log "a b"')).toBe(false);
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
