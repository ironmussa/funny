import type {
  FactoryApprovalRequest,
  FactoryFlowDefinition,
  FactoryFlowSetupView,
  FactoryFlowValidation,
  FactoryFlowOption,
  FactoryIssueBlockers,
  FactoryIssuelessFlow,
  FactoryLane,
  FactoryQueueLane,
  FactoryQueueRun,
  FactoryReadiness,
  FactoryRun,
  FactorySettings,
  FactoryStepOverrides,
  FactoryTrigger,
} from '@funny/shared/contracts/factory';
import type { FactoryRunFinding } from '@funny/shared/contracts/factory-findings';
import type { FactoryGateAnswer } from '@funny/shared/contracts/factory-gates';
import type { FactoryOutcomePeriod } from '@funny/shared/contracts/factory-outcome-periods';
import type {
  FactoryOutcomeSeriesResponse,
  FactoryOutcomesResponse,
  FactoryOutcomesSelection,
} from '@funny/shared/contracts/factory-outcomes';
import { applyFactoryRunsChanges } from '@funny/shared/contracts/factory-runs-version';

import { factoryApi } from '@/lib/api/factory';
import { createClientLogger } from '@/lib/client-logger';

import { refreshInboxIssues } from '../automations/inbox-issues';
import type { DataLayer } from '../data-layer';
import { unwrapResult, type QueryStatusView } from '../query-client';
import { getDataLayer } from '../runtime';

const log = createClientLogger('factory');

/**
 * The caller's issue factory settings for one project, as a session query. It
 * only changes through this session's own saves (the watcher never edits it,
 * except to turn it off when the caller loses access, which a reconnect's
 * resync picks up), so a save records the server's answer with
 * `writeFactorySettings`.
 */

const factorySettingsKey = (projectId: string) => ['factory', 'settings', projectId] as const;

/** How often a failed settings read is tried again while something shows it. */
export const FACTORY_SETTINGS_RETRY_MS = 15_000;

/**
 * Retries are off in the data layer, and a failed read leaves no settings,
 * which reads as "no factory": the Issues tab would hide its checkboxes until
 * something else refetched. So a reader polls only while the read has failed.
 */
export function factorySettingsQuery(projectId: string) {
  return {
    queryKey: factorySettingsKey(projectId),
    queryFn: (): Promise<FactorySettings | null> =>
      unwrapResult(factoryApi.getSettings(projectId)).catch((cause: unknown) => {
        log.warn('failed to load factory settings', {
          projectId,
          error: cause instanceof Error ? cause.message : String(cause),
        });
        throw cause;
      }),
    staleTime: 30_000,
    refetchInterval: (query: QueryStatusView) =>
      query.state.status === 'error' ? FACTORY_SETTINGS_RETRY_MS : false,
  };
}

/** What a reader with no project reads instead of its factory settings: never fetched. */
export const NO_FACTORY_SETTINGS = {
  queryKey: ['factory', 'settings', 'none'] as const,
  queryFn: (): Promise<FactorySettings | null> => Promise.resolve(null),
  enabled: false,
};

/** Read the settings again now (the Issues tab's retry after a failed read). */
export function refetchFactorySettings(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  if (layer.disposed) return Promise.resolve();
  return layer.queryClient.refetchQueries({ queryKey: factorySettingsKey(projectId), exact: true });
}

const factoryRunsKey = (projectId: string) => ['factory', 'runs', projectId] as const;

/**
 * The version of each project's cached run list, per data layer: what the next
 * poll sends so an unchanged list comes back without its runs. A version is
 * kept only while the cache holds the list it names: a local write
 * (`writeFactoryRun`) drops it, and a read with nothing cached sends none.
 */
const runListVersions = new WeakMap<DataLayer, Map<string, string>>();

function runListVersionsOf(layer: DataLayer): Map<string, string> {
  let versions = runListVersions.get(layer);
  if (!versions) {
    versions = new Map();
    runListVersions.set(layer, versions);
  }
  return versions;
}

/**
 * Read a project's runs, reusing those of the cached list the server says did
 * not change. A list whose runs all stayed keeps its reference, and a changed
 * one the references of its other runs. A read that a newer one cancelled (its
 * `signal`) leaves the version alone: its answer never reaches the cache.
 */
async function readFactoryRuns(
  projectId: string,
  layer: DataLayer,
  signal: AbortSignal,
): Promise<FactoryRun[]> {
  const versions = runListVersionsOf(layer);
  const cached = layer.queryClient.getQueryData<FactoryRun[]>(factoryRunsKey(projectId));
  const held = cached ? versions.get(projectId) : undefined;
  const answer = await unwrapResult(factoryApi.listRunsSince(projectId, held));
  if (signal.aborted) return cached ?? [];
  if (answer.runs === null) {
    // Read again: a write may have replaced the cached list while the request ran.
    const current = layer.queryClient.getQueryData<FactoryRun[]>(factoryRunsKey(projectId));
    if (current && held && versions.get(projectId) === held) {
      const runs = answer.changes ? applyFactoryRunsChanges(current, answer.changes) : current;
      if (runs) {
        versions.set(projectId, answer.version);
        return runs;
      }
    }
    versions.delete(projectId);
    return unwrapResult(factoryApi.listRuns(projectId));
  }
  versions.set(projectId, answer.version);
  return answer.runs;
}

/**
 * The caller's factory runs for a project. The server's watcher advances them
 * with no realtime event, so a reader polls while it is shown; a poll that
 * finds the list unchanged downloads no runs.
 */
export function factoryRunsQuery(projectId: string, layer: () => DataLayer = getDataLayer) {
  return {
    queryKey: factoryRunsKey(projectId),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<FactoryRun[]> =>
      readFactoryRuns(projectId, layer(), signal),
    staleTime: 10_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

/** Read the runs again now (a reader's retry after a failed read). */
export function refetchFactoryRuns(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  if (layer.disposed) return Promise.resolve();
  return layer.queryClient.refetchQueries({ queryKey: factoryRunsKey(projectId), exact: true });
}

/** A selection as a stable cache key part: `30`, or `week:2026-12-07T00:00:00.000Z`. */
const selectionKey = (selection: FactoryOutcomesSelection) =>
  'period' in selection ? `${selection.period}:${selection.start}` : String(selection.windowDays);

const factoryOutcomesKey = (projectId: string, selection: FactoryOutcomesSelection) =>
  ['factory', 'outcomes', projectId, selectionKey(selection)] as const;

export function factoryOutcomesQuery(projectId: string, selection: FactoryOutcomesSelection) {
  return {
    queryKey: factoryOutcomesKey(projectId, selection),
    queryFn: (): Promise<FactoryOutcomesResponse> =>
      unwrapResult(factoryApi.getOutcomes(projectId, selection)),
    staleTime: 30_000,
  };
}

export function factoryOutcomeSeriesQuery(
  projectId: string,
  period: FactoryOutcomePeriod,
  count: number,
) {
  return {
    queryKey: ['factory', 'outcome-series', projectId, period, count] as const,
    queryFn: (): Promise<FactoryOutcomeSeriesResponse> =>
      unwrapResult(factoryApi.getOutcomeSeries(projectId, period, count)),
    staleTime: 60_000,
  };
}

export const NO_FACTORY_OUTCOME_SERIES = {
  queryKey: ['factory', 'outcome-series', 'none'] as const,
  queryFn: (): Promise<FactoryOutcomeSeriesResponse> =>
    Promise.resolve({ period: 'week', periods: [] }),
  enabled: false,
};

export const NO_FACTORY_OUTCOMES = {
  queryKey: ['factory', 'outcomes', 'none'] as const,
  queryFn: (): Promise<FactoryOutcomesResponse> =>
    Promise.resolve({ windowDays: 30, totalRuns: 0, groups: [] }),
  enabled: false,
};

const factoryGatesKey = (projectId: string, runId: string) =>
  ['factory', 'gates', projectId, runId] as const;

export function factoryGatesQuery(projectId: string, runId: string) {
  return {
    queryKey: factoryGatesKey(projectId, runId),
    queryFn: (): Promise<FactoryGateAnswer[]> =>
      unwrapResult(factoryApi.listGates(projectId, runId)),
    staleTime: 5_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

export function refreshFactoryGates(
  projectId: string,
  runId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: factoryGatesKey(projectId, runId) });
}

const factoryFindingsKey = (projectId: string, runId: string) =>
  ['factory', 'findings', projectId, runId] as const;

/** What a run's implementing agent noticed outside its ticket (openspec project-orchestrator-tools). */
export function factoryFindingsQuery(projectId: string, runId: string) {
  return {
    queryKey: factoryFindingsKey(projectId, runId),
    queryFn: (): Promise<FactoryRunFinding[]> =>
      unwrapResult(factoryApi.listFindings(projectId, runId)),
    staleTime: 5_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

export function refreshFactoryFindings(
  projectId: string,
  runId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: factoryFindingsKey(projectId, runId) });
}

const activeFactoryRunsKey = ['factory', 'active-runs'] as const;

/**
 * The caller's runs across projects that have threads and have not ended. The
 * thread lists read it to show a factory thread as busy while its run works
 * outside the agent (CI, merge); only rows of factory threads subscribe, so a
 * session without them never polls.
 */
export function activeFactoryRunsQuery() {
  return {
    queryKey: activeFactoryRunsKey,
    queryFn: (): Promise<FactoryRun[]> => unwrapResult(factoryApi.listActiveRuns()),
    staleTime: 10_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

const queueRunsKey = ['factory', 'queue-runs'] as const;

/**
 * The factory view: the caller's unended runs across projects, queued ones
 * included, each with its project. Polled while the view is shown, like the
 * per-project run list.
 */
export function factoryQueueRunsQuery() {
  return {
    queryKey: queueRunsKey,
    queryFn: (): Promise<FactoryQueueRun[]> => unwrapResult(factoryApi.listQueueRuns()),
    staleTime: 10_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

const factoryRunDetailKey = (projectId: string, runId: string) =>
  ['factory', 'run-detail', projectId, runId] as const;

/** Full details (review criteria, findings, proof output) for one run when its dialog is open. */
export function factoryRunDetailQuery(projectId: string, runId: string) {
  return {
    queryKey: factoryRunDetailKey(projectId, runId),
    queryFn: (): Promise<FactoryRun> => unwrapResult(factoryApi.getRun(projectId, runId)),
    staleTime: 10_000,
  };
}

/** Disabled placeholder when a run has no reviews or proof details to load. */
export const NO_FACTORY_RUN_DETAIL = {
  queryKey: ['factory', 'run-detail', 'none'] as const,
  queryFn: (): Promise<FactoryRun | null> => Promise.resolve(null),
  enabled: false,
};

const queueLanesKey = ['factory', 'queue-lanes'] as const;

/** How often a lane list is read while one of its lanes is merging its base: a step of seconds. */
const LANE_MERGING_POLL_MS = 3_000;
/** How often a lane list is read otherwise: the watcher advances syncs without realtime events. */
const LANE_POLL_MS = 15_000;

/**
 * Poll faster while a lane's sync is merging (the step right after a member's
 * "Sync with base"), so its chip moves on without waiting a whole interval.
 * Reads the list cached under `key` (a `refetchInterval` gets no typed data).
 */
const lanePollInterval =
  (key: readonly unknown[], layer: () => DataLayer = getDataLayer) =>
  (): number => {
    const lanes = layer().queryClient.getQueryData<Pick<FactoryLane, 'syncState'>[]>(key);
    return lanes?.some((lane) => lane.syncState === 'merging')
      ? LANE_MERGING_POLL_MS
      : LANE_POLL_MS;
  };

/**
 * The lanes of the caller's factories across projects, with or without runs
 * on screen: the factory view's lane filter (openspec factory-lanes D10).
 */
export function factoryQueueLanesQuery() {
  return {
    queryKey: queueLanesKey,
    queryFn: (): Promise<FactoryQueueLane[]> => unwrapResult(factoryApi.listQueueLanes()),
    // The board shows each lane's sync, which the watcher advances without realtime events.
    staleTime: 10_000,
    refetchInterval: lanePollInterval(queueLanesKey),
  };
}

const approvalRequestsKey = (projectId: string) =>
  ['factory', 'approval-requests', projectId] as const;

/**
 * What agents asked the caller to approve in a project (openspec
 * factory-agent-tools), newest first. The relay sends `factory:changed` with
 * kind `approval` when one changes; the interval is a slow fallback.
 */
export function factoryApprovalRequestsQuery(projectId: string) {
  return {
    queryKey: approvalRequestsKey(projectId),
    queryFn: (): Promise<FactoryApprovalRequest[]> =>
      unwrapResult(factoryApi.listApprovalRequests(projectId)),
    staleTime: 30_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

/** What a reader with no factory to ask reads instead: never fetched. */
export const NO_FACTORY_APPROVAL_REQUESTS = {
  queryKey: ['factory', 'approval-requests', 'none'] as const,
  queryFn: (): Promise<FactoryApprovalRequest[]> => Promise.resolve([]),
  enabled: false,
};

/** Re-read the requests now (an approval or a decline closed one). */
export function refreshFactoryApprovalRequests(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: approvalRequestsKey(projectId) });
}

/** Record the server's answer for one request (a decline). */
export function writeFactoryApprovalRequest(
  projectId: string,
  request: FactoryApprovalRequest,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData<FactoryApprovalRequest[]>(
    approvalRequestsKey(projectId),
    (requests) => requests?.map((r) => (r.id === request.id ? request : r)),
  );
}

/** What a thread that is not a factory thread reads instead of a project's runs: never fetched. */
export const NO_PROJECT_FACTORY_RUNS = {
  queryKey: ['factory', 'runs', 'none'] as const,
  queryFn: (): Promise<FactoryRun[]> => Promise.resolve([]),
  enabled: false,
};

/** What a thread that is not a factory thread reads instead: never fetched. */
export const NO_ACTIVE_FACTORY_RUNS = {
  queryKey: ['factory', 'active-runs', 'none'] as const,
  queryFn: (): Promise<FactoryRun[]> => Promise.resolve([]),
  enabled: false,
};

/** Re-read the runs now (after a send, a clear or a stop all changed several at once). */
export function refreshFactoryRuns(projectId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: factoryRunsKey(projectId) });
  void layer.queryClient.invalidateQueries({ queryKey: ['factory', 'run-detail', projectId] });
  void layer.queryClient.invalidateQueries({ queryKey: activeFactoryRunsKey, exact: true });
  void layer.queryClient.invalidateQueries({ queryKey: queueRunsKey, exact: true });
}

/**
 * The flows a send may pick: the built-ins, plus the repository's flows when
 * the factory can read them. They change only with the default branch.
 */
export function factoryFlowsQuery(projectId: string) {
  return {
    queryKey: ['factory', 'flows', projectId] as const,
    queryFn: (): Promise<FactoryFlowOption[]> => unwrapResult(factoryApi.listFlows(projectId)),
    staleTime: 5 * 60_000,
  };
}

/**
 * One flow's YAML (the settings page's viewer). Read only while a flow is
 * chosen; like the flow list, it changes only with the default branch.
 */
export function factoryFlowDefinitionQuery(projectId: string, flowName: string | null) {
  return {
    queryKey: ['factory', 'flow-definition', projectId, flowName] as const,
    queryFn: (): Promise<FactoryFlowDefinition> =>
      unwrapResult(factoryApi.getFlowDefinition(projectId, flowName ?? '')),
    staleTime: 5 * 60_000,
    enabled: !!flowName,
  };
}

/**
 * How the repository merges through the merge queue (openspec
 * factory-integration D12): its rules and workflows change rarely.
 */
/** Read the factory's readiness again (after a change that affects it). */
export function refreshFactoryReadiness(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: ['factory', 'readiness', projectId] });
}

export function factoryReadinessQuery(projectId: string) {
  return {
    queryKey: ['factory', 'readiness', projectId] as const,
    queryFn: (): Promise<FactoryReadiness> => unwrapResult(factoryApi.readiness(projectId)),
    staleTime: 5 * 60_000,
  };
}

/**
 * Validate flow: the flow as an admitted run would load it now. Runs only when
 * asked (`requested`), and again each time it is asked, since the default
 * branch or the overrides may have changed.
 */
export function factoryFlowValidationQuery(
  projectId: string,
  flowName: string,
  requested: boolean,
  /** The factory's step overrides: the answer resolves with them, so it is asked again on a change. */
  overrides: FactoryStepOverrides = {},
) {
  return {
    queryKey: ['factory', 'flow-validation', projectId, flowName, overrides] as const,
    queryFn: (): Promise<FactoryFlowValidation> =>
      unwrapResult(factoryApi.validateFlow(projectId, flowName)),
    staleTime: 0,
    enabled: requested,
  };
}

/** Read the flow validation again after settings change or a setup settles. */
export function refreshFactoryFlowValidation(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({
    queryKey: ['factory', 'flow-validation', projectId],
  });
}

/** The open blockers of the selected issues (the send bar's warning). */
export function factoryBlockersQuery(projectId: string, issueNumbers: number[]) {
  const sorted = [...issueNumbers].sort((a, b) => a - b);
  return {
    queryKey: ['factory', 'blockers', projectId, sorted] as const,
    queryFn: (): Promise<FactoryIssueBlockers[]> =>
      unwrapResult(factoryApi.blockers(projectId, sorted)),
    staleTime: 30_000,
    enabled: sorted.length > 0,
  };
}

const factoryTriggersKey = (projectId: string) => ['factory', 'triggers', projectId] as const;

/**
 * The schedule triggers of the caller's factory (change flow-triggers). They
 * change only through this session's own saves, which re-read them.
 */
export function factoryTriggersQuery(projectId: string) {
  return {
    queryKey: factoryTriggersKey(projectId),
    queryFn: (): Promise<FactoryTrigger[]> => unwrapResult(factoryApi.listTriggers(projectId)),
    staleTime: 30_000,
  };
}

/** Read the triggers again after a save or a removal. */
export function refreshFactoryTriggers(projectId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: factoryTriggersKey(projectId) });
}

const factoryLanesKey = (projectId: string) => ['factory', 'lanes', projectId] as const;

/**
 * The lanes of the caller's factory (openspec factory-lanes). The watcher
 * advances syncs and marks lanes finished without realtime events, so a reader
 * polls while shown.
 */
export function factoryLanesQuery(projectId: string) {
  return {
    queryKey: factoryLanesKey(projectId),
    queryFn: (): Promise<FactoryLane[]> => unwrapResult(factoryApi.listLanes(projectId)),
    staleTime: 10_000,
    refetchInterval: lanePollInterval(factoryLanesKey(projectId)),
  };
}

/** Read the lanes again after a sync, finish or removal. */
export function refreshFactoryLanes(projectId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: factoryLanesKey(projectId) });
  void layer.queryClient.invalidateQueries({ queryKey: queueLanesKey, exact: true });
}

/**
 * Whether `flowName` can run without an issue, and the inputs to type to start
 * it. Asked again each time: the flow on the default branch may have changed.
 */
export function factoryIssuelessFlowQuery(projectId: string, flowName: string) {
  return {
    queryKey: ['factory', 'issueless-flow', projectId, flowName] as const,
    queryFn: (): Promise<FactoryIssuelessFlow> =>
      unwrapResult(factoryApi.getIssuelessFlow(projectId, flowName)),
    staleTime: 0,
    enabled: !!flowName,
  };
}

/** Put a run the server just changed into the cached list. */
export function writeFactoryRun(
  projectId: string,
  run: FactoryRun,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  // The cached list is no longer the one its version names.
  runListVersionsOf(layer).delete(projectId);
  layer.queryClient.setQueryData<FactoryRun[]>(factoryRunsKey(projectId), (runs) =>
    runs?.map((r) => (r.id === run.id ? run : r)),
  );
  layer.queryClient.setQueryData<FactoryRun>(factoryRunDetailKey(projectId, run.id), run);
  // The thread lists' and the factory view's copies: the run may have ended,
  // which drops it from there.
  void layer.queryClient.invalidateQueries({ queryKey: activeFactoryRunsKey, exact: true });
  void layer.queryClient.invalidateQueries({ queryKey: queueRunsKey, exact: true });
}

/** Record the settings a save returned (the server's confirmed state). */
export function writeFactorySettings(
  settings: FactorySettings,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData<FactorySettings | null>(
    factorySettingsKey(settings.projectId),
    settings,
  );
}

const factoryFlowSetupPrefix = (projectId: string) => ['factory', 'flow-setup', projectId] as const;

const factoryFlowSetupKey = (projectId: string, flowName?: string) =>
  flowName
    ? (['factory', 'flow-setup', projectId, flowName] as const)
    : (['factory', 'flow-setup', projectId] as const);

/** The caller's current or most recent guided flow setup for a project + flow. */
export function factoryFlowSetupQuery(projectId: string, flowName?: string) {
  return {
    queryKey: factoryFlowSetupKey(projectId, flowName),
    queryFn: (): Promise<FactoryFlowSetupView | null> =>
      unwrapResult(factoryApi.getFlowSetup(projectId, flowName)),
    staleTime: 10_000,
    refetchInterval: FACTORY_FALLBACK_POLL_MS,
  };
}

/** Write a setup row returned by a mutation into the cached query. */
export function writeFactoryFlowSetup(
  projectId: string,
  setup: FactoryFlowSetupView,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData<FactoryFlowSetupView | null>(
    factoryFlowSetupKey(projectId, setup.flowName),
    setup,
  );
  layer.queryClient.setQueryData<FactoryFlowSetupView | null>(
    factoryFlowSetupKey(projectId),
    setup,
  );
}

/** Invalidate cached flow setup queries for a project. */
export function refreshFactoryFlowSetup(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: factoryFlowSetupPrefix(projectId) });
}

/** How often a factory query re-reads while no realtime event arrives. */
const FACTORY_FALLBACK_POLL_MS = 90_000;

function invalidatePerRun(
  layer: DataLayer,
  projectId: string,
  runIds: string[] | null,
  keyFn: (projectId: string, runId: string) => readonly unknown[],
  prefix: readonly unknown[],
): void {
  if (runIds) {
    for (const runId of runIds) {
      void layer.queryClient.invalidateQueries({ queryKey: keyFn(projectId, runId) });
    }
  } else {
    void layer.queryClient.invalidateQueries({ queryKey: prefix });
  }
}

/**
 * Apply a realtime `factory:changed` event (openspec factory-change-events,
 * D4): invalidate the affected queries so mounted readers refetch.
 */
export function applyFactoryChanged(
  data: { projectId?: string; runIds?: string[] | null; kinds?: string[] } | null | undefined,
  layer: DataLayer = getDataLayer(),
): void {
  const projectId = data?.projectId;
  if (!projectId || layer.disposed) return;
  const kinds = new Set(data?.kinds ?? []);
  const runIds = data?.runIds ?? null;
  let runsInvalidated = false;

  if (kinds.has('run')) {
    refreshFactoryRuns(projectId, layer);
    refreshInboxIssues(projectId, layer);
    runsInvalidated = true;
  }
  if (kinds.has('gate')) {
    invalidatePerRun(layer, projectId, runIds, factoryGatesKey, ['factory', 'gates', projectId]);
  }
  if (kinds.has('finding')) {
    invalidatePerRun(layer, projectId, runIds, factoryFindingsKey, [
      'factory',
      'findings',
      projectId,
    ]);
  }
  if (kinds.has('settings')) {
    void layer.queryClient.invalidateQueries({ queryKey: factorySettingsKey(projectId) });
  }
  if (kinds.has('approval')) {
    void layer.queryClient.invalidateQueries({ queryKey: approvalRequestsKey(projectId) });
  }
  if (!runsInvalidated && (kinds.has('gate') || kinds.has('finding') || kinds.has('approval'))) {
    void layer.queryClient.invalidateQueries({ queryKey: factoryRunsKey(projectId) });
  }
}

/**
 * Apply a realtime `factory:setup_updated` event: invalidates both the flow
 * setup query and the flow validation query so settings reflect the new state
 * (and re-enable the switch once committed).
 */
export function applyFactorySetupUpdated(
  data: { projectId?: string; setupId?: string; state?: string } | null | undefined,
  layer: DataLayer = getDataLayer(),
): void {
  const projectId = data?.projectId;
  if (!projectId || layer.disposed) return;
  refreshFactoryFlowSetup(projectId, layer);
  refreshFactoryFlowValidation(projectId, layer);
}

/**
 * Refetch what the factory board shows (its runs and lanes) now, for the
 * header's refresh button. Resolves when the reads end, so the button can spin.
 */
export async function refreshFactoryBoard(layer: DataLayer = getDataLayer()): Promise<void> {
  await Promise.all([
    layer.queryClient.refetchQueries({ queryKey: queueRunsKey, exact: true }),
    layer.queryClient.refetchQueries({ queryKey: queueLanesKey, exact: true }),
    layer.queryClient.invalidateQueries({ queryKey: activeFactoryRunsKey, exact: true }),
  ]);
}
