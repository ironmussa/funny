import type { Automation, AutomationRun, Thread, ThreadEvent } from '@funny/shared';
import type { AutomationIssueAnswer } from '@funny/shared/contracts/automations';
import type {
  FactoryReviewResult,
  FactorySentinelResult,
  FactorySpecResult,
  FactoryTriageResult,
} from '@funny/shared/contracts/factory';
import type {
  LaneFinishAnalysis,
  PrCommentTriageResult,
  ScorerOutput,
} from '@funny/shared/contracts/factory-role-answers';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { onlineManager } from '@tanstack/query-core';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';

import '@/i18n/config';
import { seedAutomations } from '@/data/automations/testing';
import { factoryRunsQuery } from '@/data/factory/queries';
import {
  buildFactoryRun,
  buildFactorySpec,
  seedFactoryRuns,
  seedFactorySettings,
} from '@/data/factory/testing';
import { projectRemoteUrlQuery } from '@/data/git/remote';
import { projectRoleQuery } from '@/data/projects/role';
import { githubItemQuery } from '@/data/pull-requests/queries';
import { getDataLayer } from '@/data/runtime';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import type { FactoryRun, FactorySettings } from '@/lib/api/factory';
import { ThreadProvider } from '@/stores/thread-context';

import { factorySettings } from '../../__tests__/helpers/factory-settings';
import { AutomationFailedCard } from './AutomationFailedCard';
import { CardCase, CardGallery } from './CardGallery';
import { MessageContent } from './MessageContent';

/**
 * Every card an automation's or a factory agent's thread ends with, side by
 * side, to compare them. Each one is drawn from its real json answer, as the
 * conversation does; an answer no card reads would show here as code.
 */
const meta = {
  title: 'Automations/Answer cards',
  parameters: { layout: 'fullscreen' },
  // Shared with "Thread/All cards".
  excludeStories: ['ANSWER_THREADS', 'seedAnswerCards', 'AllAnswerCards'],
  // The opened issues link to the factory's threads.
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta;

export default meta;

const NOW = '2026-12-26T12:00:00.000Z';

type Answer =
  | AutomationIssueAnswer
  | FactoryReviewResult
  | FactorySentinelResult
  | FactorySpecResult
  | FactoryTriageResult
  | LaneFinishAnalysis
  | PrCommentTriageResult
  | ScorerOutput;

function AnswerCase({
  name,
  answer,
  threadId = null,
}: {
  name: string;
  answer: Answer;
  threadId?: string | null;
}) {
  return (
    <CardCase name={name}>
      <ThreadProvider threadId={threadId}>
        <MessageContent content={`\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``} />
      </ThreadProvider>
    </CardCase>
  );
}

/** Every answer became a card: none is left as a code block. */
const everyAnswerIsACard: StoryObj['play'] = async ({ canvasElement }) => {
  await within(canvasElement).findAllByTestId(/-answer-(card|triage|spec|sentinel)/);
  await expect(canvasElement.querySelector('pre')).toBeNull();
};

const PROPOSALS: AutomationIssueAnswer = {
  issues: [
    {
      title: 'Six ReviewPane tests have been skipped since March for a reason that is gone',
      body: 'All six tests in `ReviewPane.test.tsx` are skipped.\n\n- Remove the `skip`\n- Run the suite',
      findings: ['f1'],
    },
    {
      title: 'The only test that the real Claude Code runs /compact is never run',
      body: '`sdk-compaction.integration.test.ts` runs only by hand.',
      findings: ['f2'],
    },
  ],
  dismissed: [{ finding: 'f3', reason: 'A measurement, not a behavior test.' }],
};

const AUTOMATION: Automation = {
  id: 'auto-1',
  projectId: 'proj-1',
  userId: 'user-1',
  name: 'Skipped tests',
  prompt: '',
  schedule: '0 9 * * *',
  provider: 'claude',
  model: 'sonnet',
  mode: 'local',
  permissionMode: 'autoEdit',
  runsIn: 'worktree',
  enabled: true,
  maxRunHistory: 20,
  createdAt: NOW,
  updatedAt: NOW,
};

/** The run of a thread, which says what became of the agent's proposals. */
const runOf = (threadId: string, over: Partial<AutomationRun>): AutomationRun => ({
  id: `run-${threadId}`,
  automationId: AUTOMATION.id,
  threadId,
  status: 'completed',
  triageStatus: 'pending',
  startedAt: NOW,
  ...over,
});

/** The issues of `PROPOSALS`, as the run opened them. */
const OPENED = [812, 813];
const issueUrl = (number: number) => `https://github.com/acme/app/issues/${number}`;

/** What the card reads about the issues a run opened: GitHub's state, and the factory's. */
interface OpenedCase {
  name: string;
  state?: 'open' | 'closed';
  /** Null without a factory. */
  settings?: Partial<FactorySettings> | null;
  /** `unread`: the request for them failed. */
  runs?: Partial<FactoryRun>[] | 'unread';
}

/** Each on a project of its own, named by its key: the factory belongs to the project. */
const OPENED_CASES = {
  opened: { name: 'Issues opened, not in the factory' },
  'opened-in-factory': {
    name: 'Issues opened: one queued, one merging',
    runs: [
      { id: 'queued', issueNumber: 812, state: 'requested', queueOrder: 1 },
      { id: 'merging', issueNumber: 813, state: 'merging', threadIds: ['implementer'] },
    ],
  },
  'opened-closed': { name: 'Issues opened, closed since', state: 'closed' },
  'opened-paused': { name: 'Issues opened, factory paused', settings: { enabled: false } },
  'opened-no-factory': { name: 'Issues opened, no factory', settings: null },
  'opened-unread': { name: "Issues opened, the factory's state not read", runs: 'unread' },
} satisfies Record<string, OpenedCase>;

const RUNS = [
  runOf('running', { status: 'running' }),
  ...Object.keys(OPENED_CASES).map((id) =>
    runOf(id, {
      issues: OPENED.map((number, index) => ({
        number,
        url: issueUrl(number),
        findings: 1,
        findingIds: PROPOSALS.issues[index].findings,
      })),
      dismissed: [
        { id: 'f3', finding: 'bench.test.ts: skipped', reason: PROPOSALS.dismissed[0].reason },
      ],
    }),
  ),
  runOf('not-opened', { status: 'failed' }),
];

export const ANSWER_THREADS: Record<string, Thread> = Object.fromEntries(
  Object.keys(OPENED_CASES).map((id) => [id, buildThread({ id, projectId: id, readOnly: true })]),
);

function seedOpenedCase(
  projectId: string,
  { state = 'open', settings = {}, runs = [] }: OpenedCase,
) {
  const { queryClient } = getDataLayer();
  queryClient.setQueryData(projectRoleQuery(projectId).queryKey, 'owner');
  queryClient.setQueryData(
    projectRemoteUrlQuery(projectId).queryKey,
    'https://github.com/acme/app.git',
  );
  OPENED.forEach((number, index) =>
    queryClient.setQueryData(githubItemQuery(projectId, number).queryKey, {
      kind: 'issue',
      number,
      title: PROPOSALS.issues[index].title,
      state,
      url: issueUrl(number),
    }),
  );
  seedFactorySettings(projectId, settings && factorySettings({ projectId, ...settings }));
  seedFactoryRuns(projectId, runs === 'unread' ? [] : runs.map(buildFactoryRun));
  if (runs === 'unread') {
    queryClient
      .getQueryCache()
      .find({ queryKey: factoryRunsQuery(projectId).queryKey })
      ?.setState({ status: 'error', error: new Error('400') });
  }
}

const FAILED: ThreadEvent = {
  id: 'event-1',
  threadId: 'thread-1',
  type: 'automation:failed',
  data: JSON.stringify({
    message:
      "No issue was opened: the agent's answer is not valid (the json block is not valid JSON).",
  }),
  createdAt: NOW,
};

function AutomationCases() {
  return (
    <>
      <AnswerCase name="Run in progress" answer={PROPOSALS} threadId="running" />
      {Object.entries(OPENED_CASES).map(([id, { name }]) => (
        <AnswerCase key={id} name={name} answer={PROPOSALS} threadId={id} />
      ))}
      <AnswerCase name="Issues not opened" answer={PROPOSALS} threadId="not-opened" />
      <AnswerCase name="Everything dismissed" answer={{ ...PROPOSALS, issues: [] }} />
      <CardCase name="Run failed">
        <AutomationFailedCard event={FAILED} />
      </CardCase>
    </>
  );
}

/** Returns what undoes it, for the story's `beforeEach` to return. */
export function seedAnswerCards() {
  seedThreadIndex({ threadsById: ANSWER_THREADS });
  for (const [id, opened] of Object.entries(OPENED_CASES)) seedOpenedCase(id, opened);
  seedAutomations({
    automations: [AUTOMATION],
    inbox: RUNS.map((run) => ({ run, automation: AUTOMATION })),
  });
  // No server answers here: offline, the seeded state is not polled and lost.
  onlineManager.setOnline(false);
  return () => onlineManager.setOnline(true);
}

/** What an automation's thread ends with: its proposals, by what became of them, and a failure. */
export const Automations: StoryObj = {
  beforeEach: seedAnswerCards,
  render: () => (
    <CardGallery>
      <AutomationCases />
    </CardGallery>
  ),
  play: everyAnswerIsACard,
};

const CONTRACT = {
  acceptanceCriteria: [
    '`causeOf` gives a different fixed cause for each reason',
    '`bun run lint` and `bun run typecheck` pass',
  ],
  likelyPaths: ['scripts/factory-failures.ts', 'packages/server/src/**/proof.ts'],
  riskHints: ['It changes when a run stops'],
  changeKind: 'behavior' as const,
};

const TRIAGE: [string, FactoryTriageResult][] = [
  ['Triage: ready', { decision: 'ready', contract: CONTRACT }],
  [
    'Triage: needs info',
    {
      decision: 'needs_info',
      questions: ['Which Safari version?', 'Does it fail when logged out?'],
    },
  ],
  [
    'Triage: needs a spec',
    {
      decision: 'needs_spec',
      decisions: [
        { question: 'Where does the export start?', options: ['In the menu', 'In the toolbar'] },
      ],
      findings: ['Reports already have a CSV writer'],
    },
  ],
  [
    'Triage: too big',
    { decision: 'too_big', parts: ['Move the parser', 'Use it in the runner'], existing: [412] },
  ],
  ['Triage: already done', { decision: 'already_done', evidence: ['Fixed by #398'] }],
  [
    'Triage: not actionable',
    { decision: 'not_actionable', evidence: ["The client's network was down"] },
  ],
];

const OTHER_ROLES: [string, Answer][] = [
  [
    'Spec: questions',
    { status: 'questions', questions: [{ question: 'Who may export?', options: ['Admins'] }] },
  ],
  ['Spec: draft', { status: 'draft', spec: buildFactorySpec() }],
  [
    'Sentinel: revert',
    { decision: 'revert', culprit: 398, reason: 'Lint fails since this merge.' },
  ],
  ['Sentinel: escalate', { decision: 'escalate', reason: 'Two merges broke the same test.' }],
  ['Sentinel: unknown', { decision: 'unknown', reason: 'No merge explains the timeout.' }],
  ['Sentinel: unrelated', { decision: 'unrelated', reason: 'A direct push removed the file.' }],
  [
    'Pull request comments',
    {
      comments: [
        {
          id: 'c1',
          decision: 'change',
          title: 'Keep the old name',
          reply: 'Right, a caller still uses it.',
          change: 'Restore `causeOf` as an alias.',
        },
        { id: 'c2', decision: 'answer', reply: 'It is cached for a minute.' },
        { id: 'c3', decision: 'no_action' },
      ],
    },
  ],
  [
    "Lane's finish analysis",
    {
      summary: 'Two fixes of the login and one migration.',
      door: 'one-way',
      doorReason: 'The migration drops a column.',
      blastRadius: 'wide',
      risks: [{ area: 'Login', risk: 'Open sessions end' }],
      findings: [{ axis: 'spec', severity: 'high', title: 'Two of the fixes undo each other' }],
    },
  ],
  ['Scorer', { label: 'resolved', rationale: 'The cause is fixed and a test covers it.' }],
];

const cases = (answers: [string, Answer][]) =>
  answers.map(([name, answer]) => <AnswerCase key={name} name={name} answer={answer} />);

/** What the factory's read-only agents end with, but the reviewer. */
export const Factory: StoryObj = {
  render: () => <CardGallery>{cases([...TRIAGE, ...OTHER_ROLES])}</CardGallery>,
  play: everyAnswerIsACard,
};

const PASSED: FactoryReviewResult = {
  sha: 'c61709ef82898c5690aa9f144f3cf810264faeff',
  verdict: 'pass',
  summary: 'A missing worktree now reaches `failThreadOp` as a structured kind.',
  findings: [
    {
      severity: 'low',
      title: 'The new describe separates a comment from the test it explains',
      detail: 'The comment now sits above another block.',
      path: 'src/__tests__/messaging.test.ts',
      line: 414,
      axis: 'standards',
    },
  ],
  criteria: [
    { id: 'C0', status: 'met', evidence: { kind: 'code', path: 'src/service.ts', line: 88 } },
    { id: 'C1', status: 'met', evidence: { kind: 'check', name: 'typecheck' } },
  ],
};

const REVIEWS: [string, FactoryReviewResult][] = [
  ['Review: passed', PASSED],
  ['Review: passed, no findings', { ...PASSED, findings: [] }],
  [
    'Review: failed',
    {
      ...PASSED,
      verdict: 'fail',
      findings: [
        { severity: 'critical', title: 'Any user reads the thread', axis: 'defects' },
        { severity: 'high', title: 'The error is swallowed', path: 'src/a.ts', axis: 'defects' },
        { severity: 'medium', title: 'The empty list is not handled', axis: 'spec' },
        ...PASSED.findings,
      ],
      criteria: [
        ...(PASSED.criteria ?? []),
        { id: 'C2', status: 'not_met', note: 'The notice is never shown.' },
        { id: 'C3', status: 'unverified', note: 'Only a running deployment shows it.' },
      ],
      checklist: [{ item: 'The log names the thread', met: true }],
    },
  ],
];

/** What the factory's reviewer ends with. */
export const Reviews: StoryObj = {
  render: () => <CardGallery>{cases(REVIEWS)}</CardGallery>,
  play: everyAnswerIsACard,
};

/** Every answer card, without the page around them. */
export function AllAnswerCards() {
  return (
    <>
      <AutomationCases />
      {cases([...TRIAGE, ...OTHER_ROLES, ...REVIEWS])}
    </>
  );
}

/** All of them on one page. */
export const Together: StoryObj = {
  beforeEach: seedAnswerCards,
  render: () => (
    <CardGallery>
      <AllAnswerCards />
    </CardGallery>
  ),
  play: everyAnswerIsACard,
};
