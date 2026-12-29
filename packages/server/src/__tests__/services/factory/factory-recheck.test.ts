/** What the re-run of a red base commit's checks says (openspec factory-flaky-base-recheck, D2). */
import { describe, expect, test } from 'bun:test';

import type { CiState } from '../../../services/factory/host/index.js';
import {
  nextRecheckStep,
  RECHECK_LIMIT_MS,
  type RecheckStep,
} from '../../../services/factory/roles/factory-recheck.js';

const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const url = (job: number) => `https://github.com/o/r/actions/runs/7/job/${job}`;
const failing = (job: number, conclusion = 'failure'): CiState => ({
  kind: 'failing',
  checks: [{ name: 'test', conclusion, excerpt: '', url: url(job) }],
});
const GREEN: CiState = { kind: 'green' };
const PENDING: CiState = { kind: 'pending' };
const FIRST = failing(1);
const AGAIN = failing(2);
const CANCELLED = failing(2, 'cancelled');
const LATE = RECHECK_LIMIT_MS + 1;

const wait: RecheckStep = { kind: 'wait' };
const flaky: RecheckStep = { kind: 'flaky' };
const recovered: RecheckStep = { kind: 'recovered' };
const confirmed: RecheckStep = { kind: 'confirmed', unanswered: false };
const unanswered: RecheckStep = { kind: 'confirmed', unanswered: true };

interface Case {
  what: string;
  commit: CiState | null;
  head: CiState;
  after?: number;
  holds?: boolean;
  step: RecheckStep;
}

const CASES: Case[] = [
  { what: 'passed', commit: GREEN, head: GREEN, step: flaky },
  { what: 'passed, and a later commit is red', commit: GREEN, head: AGAIN, step: flaky },
  { what: 'failed again', commit: AGAIN, head: AGAIN, step: confirmed },
  { what: 'the first failure still shown', commit: FIRST, head: FIRST, step: wait },
  { what: 'running', commit: PENDING, head: PENDING, step: wait },
  { what: 'unreadable', commit: null, head: AGAIN, step: wait },
  { what: 'cancelled, green head', commit: CANCELLED, head: GREEN, step: recovered },
  { what: 'cancelled, pending head', commit: CANCELLED, head: PENDING, step: wait },
  {
    what: 'cancelled, head with no check yet',
    commit: CANCELLED,
    head: { kind: 'none' },
    step: wait,
  },
  { what: 'cancelled, red head', commit: CANCELLED, head: failing(3), step: unanswered },
  {
    what: 'cancelled, head still pending late',
    commit: CANCELLED,
    head: PENDING,
    after: LATE,
    step: unanswered,
  },
  {
    what: 'late, first failure still shown',
    commit: FIRST,
    head: FIRST,
    after: LATE,
    step: unanswered,
  },
  {
    what: 'late, green head',
    commit: PENDING,
    head: GREEN,
    after: LATE,
    holds: false,
    step: recovered,
  },
  { what: 'green head while admissions wait', commit: PENDING, head: GREEN, step: recovered },
  { what: 'green head while they go on', commit: PENDING, head: GREEN, holds: false, step: wait },
  { what: 'failed again, green head', commit: AGAIN, head: GREEN, holds: false, step: recovered },
  {
    what: 'kept from running by a limit, red head',
    commit: {
      kind: 'blocked',
      checks: [{ name: 'test', conclusion: 'failure', excerpt: '', url: url(2) }],
    },
    head: failing(3),
    step: unanswered,
  },
];

describe('nextRecheckStep', () => {
  for (const { what, commit, head, after = 0, holds = true, step } of CASES) {
    test(what, () => {
      const check = {
        name: 'test',
        url: url(1),
        failedStep: null,
        failedTests: [],
        passedBefore: !holds,
      };
      const recheck = { askedAt: new Date(NOW).toISOString(), holds, checks: [check] };
      expect(
        nextRecheckStep({ recheck, commitCi: commit, headCi: head, now: NOW + after }),
      ).toEqual(step);
    });
  }
});
