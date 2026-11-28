import { describe, expect, test } from 'bun:test';

import {
  CI_BLOCKED_CAUSE_TEXT,
  ciBlockedCauseOf,
  ciBlockedCausesIn,
  ciBlockedCommitIn,
} from '../ci-blocked-cause.js';

describe('CI blocked by a GitHub limit', () => {
  test('finds the limit in what GitHub writes', () => {
    expect(
      ciBlockedCauseOf(
        'The job was not started because an Actions budget is preventing further use.',
      ),
    ).toBe('actions-budget');
    expect(
      ciBlockedCauseOf('##[error]Failed to CreateArtifact: Artifact storage quota has been hit.'),
    ).toBe('artifact-quota');
    expect(ciBlockedCauseOf('recent account payments have failed')).toBe('billing');
    expect(ciBlockedCauseOf('##[error]Process completed with exit code 1.')).toBeNull();
  });

  test('reads the causes back from a run reason', () => {
    const reason = `wait_ci[ci] failed: Checks that need a person, not a code change: a (${CI_BLOCKED_CAUSE_TEXT['actions-budget']}); b (${CI_BLOCKED_CAUSE_TEXT['artifact-quota']})`;
    expect(ciBlockedCausesIn(reason)).toEqual(['actions-budget', 'artifact-quota']);
    expect(
      ciBlockedCausesIn('Checks that need a person, not a code change: x (error: add a card)'),
    ).toEqual([]);
    expect(ciBlockedCausesIn('wait_ci[ci] failed: Failing checks: test')).toBeNull();
  });

  test('reads the commit a blocked verdict checked; none for a red one', () => {
    expect(
      ciBlockedCommitIn(
        'wait_ci[ci] failed: Checks that need a person, not a code change: a (x)\n\nCommit checked: d3806c6a8f78',
      ),
    ).toBe('d3806c6a8f78');
    expect(
      ciBlockedCommitIn('wait_ci[ci] failed: Failing checks: test\n\nCommit checked: d3806c6a'),
    ).toBeNull();
    expect(ciBlockedCommitIn('Checks that need a person, not a code change: a (x)')).toBeNull();
  });
});
