import { expect, test } from 'bun:test';

import { headsIn, leakFindings } from '../leaked-secrets';

test('reads the branches of git ls-remote', () => {
  expect([...headsIn('aaa\trefs/heads/master\nbbb\trefs/heads/funny/x\n')]).toEqual([
    ['master', 'aaa'],
    ['funny/x', 'bbb'],
  ]);
});

test('a finding says where the secret is and never what it is', () => {
  const leak = {
    ...{ RuleID: 'github-pat', File: 'a.ts', StartLine: 3, Date: '2026-12-25T10:00:00Z' },
    Commit: 'a'.repeat(40),
    // What the scanner adds, redacted or not.
    ...{ Secret: 'the-secret', Match: 'token = the-secret', Line: 'token = the-secret' },
  };
  const found = leakFindings([leak, leak], () => ['funny/x']);
  expect(found).toEqual([
    JSON.stringify({
      ...{ id: 'leaked-secret:github-pat:a.ts:aaaaaaaaaaaa:3', date: '2026-12-25' },
      branches: ['funny/x'],
    }),
  ]);
  expect(leakFindings([leak, { ...leak, StartLine: 9 }], () => [])).toHaveLength(2);
  expect(found.join()).not.toContain('the-secret');
});
