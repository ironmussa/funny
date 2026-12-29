import type { FactoryApprovalRequest, FactoryRun } from '@funny/shared/contracts/factory';
import type { FactoryRunFinding } from '@funny/shared/contracts/factory-findings';
import type { FactoryGateAnswer } from '@funny/shared/contracts/factory-gates';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';

import '@/i18n/config';
import { CardCases, CardGallery } from '@/components/thread/CardGallery';
import { FactoryApprovalRequestCard } from '@/components/thread/FactoryApprovalRequestCard';
import { FactoryRunFailure } from '@/components/thread/FactoryRunFailureCard';
import { RegressionProofDetails } from '@/components/thread/FactoryRunProofCard';
import { buildFactoryRun, buildFactorySpec, seedFactoryRuns } from '@/data/factory/testing';
import { seedProjects } from '@/data/projects/testing';
import type { FactoryQueueRun, FactoryRegressionProof } from '@/lib/api/factory';

import { FactoryGateCard } from './FactoryGateCard';
import { FindingCard } from './run-detail/RunFindings';
import { RunSpec } from './run-detail/RunSpec';
import { RunReviews, RunTriage } from './run-detail/sections';

/**
 * Every card about a factory run, in a thread and in the run's detail, side by
 * side, to compare them. What the factory's agents answer is in
 * "Automations/Answer cards".
 */
const meta = {
  title: 'Factory/Cards',
  parameters: { layout: 'fullscreen' },
  // Shared with "Thread/All cards".
  excludeStories: ['seedFactoryCards', 'FactoryThreadCards'],
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta;

export default meta;

const AT = '2026-12-26T12:00:00.000Z';
const PR = 'https://github.com/acme/app/pull/12';
const SHA = 'c61709ef82898c5690aa9f144f3cf810264faeff';
const SPEC = buildFactorySpec();
const noop = () => {};

const run = (over: Partial<FactoryRun>): FactoryQueueRun => ({
  ...buildFactoryRun({ issueNumber: 42, completedAt: null, ...over }),
  projectId: 'p1',
});

const draftSpec = {
  threadId: 't-spec',
  revision: 2,
  latest: { status: 'draft', spec: SPEC },
} as const;

const RUNS = [
  run({
    id: 'failed',
    threadIds: ['failed'],
    state: 'failed',
    currentStep: 'ci',
    failureReason: 'The lint job failed twice.',
  }),
  run({ id: 'no-change', threadIds: ['no-change'], state: 'no_change' }),
  run({
    id: 'held',
    threadIds: ['held'],
    state: 'waiting_human',
    currentStep: 'merge',
    failureReason: 'high risk',
    prUrl: PR,
    risk: { headSha: SHA, level: 'high', reasons: ['touches packages/server/src/auth'] },
  }),
  run({ id: 'approved', state: 'merging', prUrl: PR }),
  run({ id: 'spec', state: 'needs_spec', spec: draftSpec }),
];

const request = (id: string, over: Partial<FactoryApprovalRequest>): FactoryApprovalRequest => ({
  id,
  runId: id,
  projectId: 'p1',
  threadId: 't1',
  kind: 'merge',
  sha: SHA,
  state: 'pending',
  createdAt: AT,
  resolvedAt: null,
  specRevision: null,
  ...over,
});

const REQUESTS = [
  request('held', {}),
  request('approved', { state: 'approved' }),
  request('declined', { runId: 'held', state: 'declined' }),
  request('spec', { kind: 'spec', sha: '', specRevision: 2 }),
];

const PROOF: FactoryRegressionProof = {
  headSha: SHA,
  verdict: 'pass',
  files: ['packages/server/src/__tests__/logout.test.ts'],
  commands: ['bun test packages/server/src/__tests__/logout.test.ts'],
  outputTail: '1 fail: the session row stays',
  ranAt: AT,
};

const GATE: FactoryGateAnswer = {
  id: 'g1',
  runId: 'r1',
  stepId: 'confirm_migrations',
  visit: '1',
  message: 'This PR touches database migrations. Confirm before merging.',
  state: 'open',
  headSha: SHA,
  answeredBy: null,
  comment: null,
  openedAt: AT,
  expiresAt: null,
  answeredAt: null,
};

const FINDING: FactoryRunFinding = {
  id: 'f1',
  runId: 'r1',
  kind: 'bug',
  title: 'The login page keeps the last user name',
  detail: 'Seen while testing the logout.',
  paths: ['packages/client/src/pages/LoginPage.tsx'],
  state: 'open',
  issueNumber: null,
  dismissReason: null,
  createdAt: AT,
};

const REVIEWED = run({
  reviews: [
    {
      sha: SHA,
      verdict: 'fail',
      summary: 'The cookie is cleared but the session row stays in `sessions`.',
      findings: [
        { severity: 'high', title: 'Session row not deleted', path: 'src/logout.ts', line: 31 },
      ],
      reviewedAt: AT,
      threadId: 't-rev-1',
    },
    {
      sha: 'bbb2222ffff',
      carriedFrom: 'aaa1111ffff',
      verdict: 'pass',
      summary: 'Looks right.',
      findings: [],
      reviewedAt: AT,
      threadId: 't-rev-2',
    },
  ],
});

const triage = (over: Partial<NonNullable<FactoryRun['triage']>>) =>
  run({ triage: { decision: 'needs_info', at: AT, threadId: 't-triage', ...over } });

/** The ones a thread's conversation shows. */
const THREAD_CASES = {
  'Thread: run failed': <FactoryRunFailure projectId="p1" threadId="failed" />,
  'Thread: no change': <FactoryRunFailure projectId="p1" threadId="no-change" />,
  'Thread: held as high risk': <FactoryRunFailure projectId="p1" threadId="held" />,
  'Thread: approval asked': <FactoryApprovalRequestCard projectId="p1" requestId="held" />,
  'Thread: approved': <FactoryApprovalRequestCard projectId="p1" requestId="approved" />,
  'Thread: declined': <FactoryApprovalRequestCard projectId="p1" requestId="declined" />,
  'Thread: spec approval asked': <FactoryApprovalRequestCard projectId="p1" requestId="spec" />,
  'Proof: passed': <RegressionProofDetails projectId="p1" prUrl={PR} proof={PROOF} />,
  'Proof: failed': (
    <RegressionProofDetails
      projectId="p1"
      prUrl={PR}
      proof={{ ...PROOF, verdict: 'fail', finding: 'The changed tests also pass without the fix.' }}
    />
  ),
  'Proof: skipped': (
    <RegressionProofDetails
      projectId="p1"
      prUrl={PR}
      proof={{ headSha: SHA, verdict: 'skipped', finding: 'No test changed.', ranAt: AT }}
    />
  ),
} satisfies Record<string, ReactNode>;

/** The ones only the run's detail shows. */
const DETAIL_CASES = {
  'Gate: open': <FactoryGateCard prUrl={PR} gate={GATE} onAnswer={noop} />,
  'Gate: approved': (
    <FactoryGateCard
      prUrl={PR}
      gate={{ ...GATE, state: 'approved', comment: 'Looks safe' }}
      onAnswer={noop}
    />
  ),
  'Finding: open': <FindingCard run={RUNS[0]} finding={FINDING} onDismiss={noop} />,
  'Finding: became an issue': (
    <FindingCard
      run={RUNS[0]}
      finding={{ ...FINDING, state: 'issue_opened', issueNumber: 812 }}
      onDismiss={noop}
    />
  ),
  'Detail: triage ready': (
    <RunTriage
      run={triage({
        decision: 'ready',
        contract: {
          acceptanceCriteria: ['Logging out clears the session cookie'],
          likelyPaths: ['packages/server/src/auth/**'],
          riskHints: [],
        },
      })}
    />
  ),
  'Detail: triage asked': (
    <RunTriage run={triage({ superseded: true, items: ['Which page?', 'Which browser?'] })} />
  ),
  'Detail: triage gave nothing': <RunTriage run={triage({ decision: 'none' })} />,
  'Detail: reviews': <RunReviews run={REVIEWED} />,
  'Detail: spec questions': (
    <RunSpec
      run={run({
        state: 'needs_spec',
        spec: {
          threadId: 't-spec',
          revision: 1,
          latest: {
            status: 'questions',
            questions: [{ question: 'Who may export?', options: ['Admins', 'Everyone'] }],
          },
        },
      })}
    />
  ),
  'Detail: spec draft': <RunSpec run={run({ state: 'needs_spec', spec: draftSpec })} />,
  'Detail: spec approved': (
    <RunSpec
      run={run({
        state: 'waiting_ci',
        spec: { ...draftSpec, approved: { spec: SPEC, revision: 2, by: 'someone', at: AT } },
      })}
    />
  ),
} satisfies Record<string, ReactNode>;

export function seedFactoryCards() {
  seedProjects([
    { id: 'p1', name: 'app', path: '/repo/app', userId: 'user-1', sortOrder: 0, createdAt: AT },
  ]);
  seedFactoryRuns('p1', RUNS, REQUESTS);
}

export function FactoryThreadCards() {
  return <CardCases cases={THREAD_CASES} />;
}

export const Together: StoryObj = {
  beforeEach: seedFactoryCards,
  render: () => (
    <CardGallery>
      <FactoryThreadCards />
      <CardCases cases={DETAIL_CASES} />
    </CardGallery>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-run-failure-card')).toBeInTheDocument();
    await expect(canvas.getByTestId('factory-spec-request-card-spec')).toBeInTheDocument();
  },
};
