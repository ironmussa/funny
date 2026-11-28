import { describe, expect, test } from 'bun:test';

import {
  retryResumesAtCi,
  type RetryRun,
} from '../../../services/factory/engine/factory-retry-resume.js';

const blockedReason =
  'wait_ci[ci] failed: Checks that need a person, not a code change: Semgrep (GitHub Actions artifact storage full)\n\nCommit checked: d3806c6a8f78685afafe46345bfa0295322c3a6d';

const parkedAtCi: RetryRun = {
  state: 'waiting_human',
  failureReason: blockedReason,
  prUrl: 'https://github.com/o/r/pull/2162',
  threadIds: ['implement', 'review'],
};

const headIs = (sha: string | null) => async () => sha;

describe('where a retry starts a run parked at CI', () => {
  test('CI that could not run, same head: resumes at CI', async () => {
    const head = headIs('d3806c6a8f78685afafe46345bfa0295322c3a6d');
    expect(await retryResumesAtCi(parkedAtCi, ['implement'], head)).toBe(true);
  });

  test('a push since CI looked: starts over after implement, as any retry', async () => {
    expect(await retryResumesAtCi(parkedAtCi, ['implement'], headIs('0123456789abcdef'))).toBe(
      false,
    );
  });

  test('GitHub cannot say the head: starts over after implement', async () => {
    expect(await retryResumesAtCi(parkedAtCi, ['implement'], headIs(null))).toBe(false);
  });

  test('checks that failed in the code: starts over after implement', async () => {
    const red = {
      ...parkedAtCi,
      failureReason:
        'wait_ci[ci] failed: Failing checks: test\n\nCommit checked: d3806c6a8f78685afafe46345bfa0295322c3a6d',
    };
    const head = headIs('d3806c6a8f78685afafe46345bfa0295322c3a6d');
    expect(await retryResumesAtCi(red, ['implement'], head)).toBe(false);
  });

  test('the implement checkout is not kept: starts over from implement', async () => {
    const head = headIs('d3806c6a8f78685afafe46345bfa0295322c3a6d');
    expect(await retryResumesAtCi(parkedAtCi, [], head)).toBe(false);
  });

  test('a failed run (not waiting for a person) is not resumed at CI', async () => {
    const head = headIs('d3806c6a8f78685afafe46345bfa0295322c3a6d');
    expect(await retryResumesAtCi({ ...parkedAtCi, state: 'failed' }, ['implement'], head)).toBe(
      false,
    );
  });
});
