import {
  decodeFactoryRunReason,
  factoryRunBranch,
  factoryRunBranchProblem,
  isFactoryRunInDelivery,
  EMPTY_FACTORY_RUN_METRICS,
  offeredFactoryRunControls,
} from '@funny/shared/contracts/factory';
import type { FactoryRun, FactorySettings, FactorySpec } from '@funny/shared/contracts/factory';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { factorySettingsQuery } from './queries';

/**
 * A complete `FactoryRun` for tests and stories (a merged label run); overrides
 * win. Its `reason`, `controls`, `headBranch` and `branchProblem` are what the server would send for the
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
    'reason' | 'controls' | 'delivery' | 'headBranch' | 'branchProblem'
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
    hold: null,
    ...overrides,
  };
  return {
    ...run,
    reason: decodeFactoryRunReason(run.failureReason),
    controls: offeredFactoryRunControls(run, { replacement: null }),
    delivery: isFactoryRunInDelivery(run),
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
