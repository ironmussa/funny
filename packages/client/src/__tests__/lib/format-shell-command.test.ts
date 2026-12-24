import { describe, expect, test } from 'vitest';

import { formatShellCommand } from '@/lib/format-shell-command';

const LONG = 'packages/core/src/agents/llm/agent-executor.ts';

describe('formatShellCommand', () => {
  test.each([
    ['a short chain stays on one line', 'cd foo && ls | head', 'cd foo && ls | head'],
    [
      'each ; statement gets its line',
      'git status --short | head; git log --oneline -1; ls',
      'git status --short | head;\ngit log --oneline -1;\nls',
    ],
    [
      'a long chain breaks before its operators',
      `cat ${LONG} | head -330 && cat ${LONG}`,
      `cat ${LONG}\n  | head -330\n  && cat ${LONG}`,
    ],
    ['a loop keeps its do', 'for f in a b; do echo $f; done', 'for f in a b; do echo $f;\ndone'],
    ['the lines of a script are kept', 'ls;\n\n  pwd\nid', 'ls;\n\n  pwd\nid'],
  ])('%s', (_name, command, expected) => {
    expect(formatShellCommand(command)).toBe(expected);
  });

  test.each([
    ['quoted operators', `rg "a; b|c" 'x; y'`],
    ['an escaped semicolon', 'fd x -exec rm {} \\;'],
    ['a substitution or a subshell', 'echo $(a; b) (c; d)'],
    ['a comment', 'ls # one; two'],
    ['a here-document', "cat <<'EOF'\na; b\nEOF"],
    ['a line continuation', 'a \\\n  --b; c'],
    ['nested quotes in a substitution', 'echo "$(x "a; b")"; ls'],
    ['an open quote', 'echo "a; b'],
    ['a closing bracket with no opening', 'case $x in a) b;; esac'],
  ])('leaves %s alone', (_name, command) => {
    expect(formatShellCommand(command)).toBe(command);
  });

  test('changes whitespace only', () => {
    const command = `git status --short | head; sed -n 1,60p ${LONG}; rg -ln "a|b" packages 2>&1 || echo none; ls ${LONG}`;
    expect(formatShellCommand(command).replace(/\s+/g, '')).toBe(command.replace(/\s+/g, ''));
  });
});
