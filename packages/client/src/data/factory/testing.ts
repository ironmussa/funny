import {
  decodeFactoryRunReason,
  isFactoryRunInDelivery,
  EMPTY_FACTORY_RUN_METRICS,
  offeredFactoryRunControls,
  factoryRunBranch,
  factoryRunBranchProblem,
} from '@funny/shared/contracts/factory';
import type {
  FactoryApprovalRequest,
  FactoryRun,
  FactorySettings,
  FactorySpec,
} from '@funny/shared/contracts/factory';
import {
  factoryRunActiveWait,
  NO_FACTORY_RUN_WAIT_CONTEXT,
} from '@funny/shared/contracts/factory-run-waits';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { factoryApprovalRequestsQuery, factoryRunsQuery, factorySettingsQuery } from './queries';

/**
 * A complete `FactoryRun` for tests and stories (a merged label run); overrides
 * win. Its `reason`, `controls`, `activeWait`, `headBranch` and `branchProblem` are what the server would send for the
 * resulting run (with no newer run of its issue), unless overridden.
 */
/**
 * A spec draft in the `to-spec` template (openspec factory-spec-node): a
 * logout button. `overrides` replace whole fields.
 */
export function buildFactorySpec(overrides: Partial<FactorySpec> = {}): FactorySpec {
  return {
    problem: 'A user on a shared computer cannot end their session.',
    solution: 'The user menu offers Log out, which ends the session.',
    userStories: [
      {
        actor: 'signed-in user',
        feature: 'to log out from the user menu',
        benefit: 'nobody else uses my session',
      },
    ],
    decisions: [{ question: 'Where does it live?', answer: 'In the user menu' }],
    implementation: ['The session store gains an end-session operation'],
    testing: { seams: ['The user menu component test'], modules: [], priorArt: [] },
    outOfScope: [],
    notes: [],
    validation: ['Log out ends the session'],
    contract: { acceptanceCriteria: ['A user can log out'], likelyPaths: [], riskHints: [] },
    ...overrides,
  };
}

export function buildFactoryRun(overrides: Partial<FactoryRun> = {}): FactoryRun {
  const run: Omit<
    FactoryRun,
    'reason' | 'controls' | 'delivery' | 'activeWait' | 'headBranch' | 'branchProblem'
  > & { headBranch?: string; branchProblem?: FactoryRun['branchProblem'] } = {
    id: 'run-1',
    factoryId: 'f1',
    issueNumber: 1,
    issueTitle: null,
    triggerName: null,
    baseBranch: null,
    lane: null,
    prBase: null,
    inputs: {},
    prUrl: null,
    state: 'merged',
    currentStep: null,
    threadIds: [],
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T01:00:00.000Z',
    source: 'label',
    flowName: 'issue-to-merge',
    queueOrder: null,
    waitReason: null,
    unlinkedBlockers: null,
    flowSteps: [],
    failureReason: null,
    admittedAt: null,
    metrics: { ...EMPTY_FACTORY_RUN_METRICS },
    regressionProof: null,
    reviews: [],
    risk: null,
    triage: null,
    flowSource: null,
    flowCommit: null,
    flowBuildVersion: null,
    definitionCommit: null,
    stepOptions: [],
    roleThreads: [],
    spec: null,
    mergeApproval: null,
    riskWaiver: null,
    changeKind: null,
    hold: null,
    ...overrides,
  };
  return {
    ...run,
    reason: decodeFactoryRunReason(run.failureReason),
    controls: offeredFactoryRunControls(run, { replacement: null }),
    delivery: isFactoryRunInDelivery(run),
    // A merge lane's holder is the server's to read: a story passes `activeWait` for that one.
    activeWait: factoryRunActiveWait(run, NO_FACTORY_RUN_WAIT_CONTEXT),
    headBranch: factoryRunBranch(run),
    branchProblem: factoryRunBranchProblem({ ...run, stackedOn: null }),
    ...overrides,
  };
}

/** Seed a project's factory settings into its cached read (tests and stories). */
export function seedFactorySettings(
  projectId: string,
  settings: FactorySettings | null,
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData(factorySettingsQuery(projectId).queryKey, settings);
}

/** Seed a project's runs, and what its agents asked to approve, into their cached reads. */
export function seedFactoryRuns(
  projectId: string,
  runs: FactoryRun[],
  requests: FactoryApprovalRequest[] = [],
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData(factoryRunsQuery(projectId).queryKey, runs);
  layer.queryClient.setQueryData(factoryApprovalRequestsQuery(projectId).queryKey, requests);
}
