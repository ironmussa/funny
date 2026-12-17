/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Pure aggregation of a factory's runs over a rolling window (openspec
 * factory-definition-and-measurement, D1): groups runs by (step, provider,
 * model, flow version) and attributes run-level figures (first review passed,
 * mean agent fixes, red CI rounds, merged runs, median time to merge) to the
 * run's implementing step. Read-only roles (`triage`, `review`) get their own
 * groups with step durations and verdict counts; roles from runs without a
 * recorded agent appear under provider=null, model=null ("not recorded").
 */

import type { FactoryReviewVerdict, FactoryStepTiming } from '@funny/shared/contracts/factory';
import type { FactoryGateOutcomeRecord } from '@funny/shared/contracts/factory-gate-outcomes';
import type { FactoryOutcomePeriod } from '@funny/shared/contracts/factory-outcome-periods';
import {
  FACTORY_OUTCOMES_WINDOWS,
  type FactoryMergeSignal,
  type FactoryMergeState,
  type FactoryOutcomeFigures,
  type FactoryOutcomeGroup,
  type FactoryOutcomesResponse,
  type FactoryOutcomesWindow,
} from '@funny/shared/contracts/factory-outcomes';
import type {
  FactoryScoreRecord,
  FactoryScorerSummary,
} from '@funny/shared/contracts/factory-scorers';

import { durabilityFiguresOf } from '../durability/index.js';
import type { FactoryRunView } from '../runs/index.js';
import { personWaitsOf } from './person-waits.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export type OutcomeRun = Pick<
  FactoryRunView,
  | 'id'
  | 'state'
  | 'startedAt'
  | 'admittedAt'
  | 'completedAt'
  | 'flowSource'
  | 'flowCommit'
  | 'flowBuildVersion'
  | 'metrics'
  | 'reviews'
  | 'triage'
  | 'stepOptions'
  | 'roleThreads'
>;

interface GroupAccumulator {
  step: string;
  provider: string | null;
  model: string | null;
  flowSource: OutcomeRun['flowSource'];
  flowVersion: string | null;
  runIds: Set<string>;
  isImplementing: boolean;
  isRole: boolean;
  firstReviewPassed: number;
  firstReviewTotal: number;
  agentFixes: number[];
  ciRedRounds: number;
  mergedRuns: number;
  stepDurationsMs: number[];
  timeToMergeMs: number[];
  verdicts: Record<string, number>;
  /** Per scorer: merged runs scored and passed, and the runs that did not merge, apart. */
  scorerTotals: Map<string, ScorerTally>;
  /** Costs of the group's runs (implementing) or role threads (role) that have one. */
  costs: number[];
  /** Merged runs among those with a cost (implementing groups). */
  mergedWithCost: number;
  /** Runs with a gate outcome record, their waits for a person, and the merges nobody acted on. */
  personWaitRuns: number;
  personWaits: number;
  personWaitMs: number[];
  mergedWithoutPerson: number;
  /** The durability results of the group's watched merged runs. */
  mergeChecks: MergeOutcome[];
}

/**
 * What the reader adds to the runs (openspec factory-outcomes-over-time):
 * each run's cost (stored when it ended, summed live otherwise) and the
 * stored cost of each thread that still exists, for role groups.
 */
export interface OutcomeExtras {
  runCosts?: ReadonlyMap<string, number | null>;
  threadCosts?: ReadonlyMap<string, number>;
  /** Each run's gate outcome records, for the waits for a person. */
  gateRecords?: ReadonlyMap<string, readonly FactoryGateOutcomeRecord[]>;
  /** Merged runs whose durability watch is still running: their period stays open. */
  watchingRunIds?: ReadonlySet<string>;
  /** Each watched merged run's durability result (a run never watched has none). */
  mergeChecks?: ReadonlyMap<string, MergeOutcome>;
}

/** What the breakdown reads of a merged run's watch. */
export interface MergeOutcome {
  state: FactoryMergeState;
  signal: FactoryMergeSignal | null;
}

interface ScorerTally {
  merged: { scored: number; passed: number };
  notMerged: { scored: number; passed: number };
}

interface RoleAgentBucket {
  provider: string | null;
  model: string | null;
  threadIds: Set<string>;
}

function reviewPassed(review: FactoryReviewVerdict): boolean {
  const blocking = review.findings.some(
    (finding) => finding.severity === 'critical' || finding.severity === 'high',
  );
  return review.verdict === 'pass' || (review.findings.length > 0 && !blocking);
}

function medianOf(values: readonly number[]): number | null {
  const count = values.length;
  if (count === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const middle = Math.floor(count / 2);
  if (count % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The version key of the flow a run executed (`flowCommit` or `flowBuildVersion`). */
export function flowVersionOf(run: OutcomeRun): string | null {
  if (run.flowSource === 'repository') return run.flowCommit;
  if (run.flowSource === 'built-in') return run.flowBuildVersion;
  return run.flowCommit ?? run.flowBuildVersion ?? null;
}

function getOrCreateGroup(
  map: Map<string, GroupAccumulator>,
  step: string,
  provider: string | null,
  model: string | null,
  flowSource: OutcomeRun['flowSource'],
  flowVersion: string | null,
  isRole: boolean,
): GroupAccumulator {
  const key = JSON.stringify([step, provider, model, flowSource, flowVersion]);
  const existing = map.get(key);
  if (existing) return existing;
  const created: GroupAccumulator = {
    step,
    provider,
    model,
    flowSource,
    flowVersion,
    runIds: new Set(),
    isImplementing: false,
    isRole,
    firstReviewPassed: 0,
    firstReviewTotal: 0,
    agentFixes: [],
    ciRedRounds: 0,
    mergedRuns: 0,
    stepDurationsMs: [],
    timeToMergeMs: [],
    verdicts: {},
    scorerTotals: new Map(),
    costs: [],
    mergedWithCost: 0,
    personWaitRuns: 0,
    personWaits: 0,
    personWaitMs: [],
    mergedWithoutPerson: 0,
    mergeChecks: [],
  };
  map.set(key, created);
  return created;
}

export function implementingStepOf(run: OutcomeRun) {
  if (run.stepOptions.length === 0) return null;
  return (
    run.stepOptions.find((entry) => entry.stepId === 'implement') ??
    run.stepOptions.find((entry) => entry.thread === 'continue') ??
    run.stepOptions[0] ??
    null
  );
}

function completedDurations(timings: readonly FactoryStepTiming[], step: string): number[] {
  const durations: number[] = [];
  for (const timing of timings) {
    if (timing.step !== step || !timing.finishedAt) continue;
    const start = Date.parse(timing.startedAt);
    const end = Date.parse(timing.finishedAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      durations.push(end - start);
    }
  }
  return durations;
}

function stepOrderRank(step: string): number {
  if (step === 'implement') return 0;
  if (step === 'triage') return 2;
  if (step === 'review') return 3;
  return 1;
}

function compareNullableText(a: string | null, b: string | null): number {
  return (a ?? '').localeCompare(b ?? '');
}

function compareGroups(a: FactoryOutcomeGroup, b: FactoryOutcomeGroup): number {
  const rank = stepOrderRank(a.step) - stepOrderRank(b.step);
  if (rank !== 0) return rank;
  const step = a.step.localeCompare(b.step);
  if (step !== 0) return step;
  const recorded = Number(a.provider === null) - Number(b.provider === null);
  if (recorded !== 0) return recorded;
  if (b.runs !== a.runs) return b.runs - a.runs;
  return (
    compareNullableText(a.provider, b.provider) ||
    compareNullableText(a.model, b.model) ||
    compareNullableText(a.flowVersion, b.flowVersion)
  );
}

function countAgentsPerStep(run: OutcomeRun): Map<string, number> {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const entry of run.stepOptions) {
    const key = `${entry.stepId}\0${entry.provider}\0${entry.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts.set(entry.stepId, (counts.get(entry.stepId) ?? 0) + 1);
  }
  return counts;
}

function attributeMergeCheck(
  acc: GroupAccumulator,
  run: OutcomeRun,
  check: MergeOutcome | undefined,
) {
  if (run.state === 'merged' && check) acc.mergeChecks.push(check);
}

function attributeCost(acc: GroupAccumulator, run: OutcomeRun, cost: number | null): void {
  if (cost === null) return;
  acc.costs.push(cost);
  if (run.state === 'merged') acc.mergedWithCost += 1;
}

function attributePersonWaits(
  acc: GroupAccumulator,
  run: OutcomeRun,
  records: readonly FactoryGateOutcomeRecord[],
): void {
  const waits = personWaitsOf(run, records);
  if (!waits.recorded) return;
  acc.personWaitRuns += 1;
  acc.personWaits += waits.waits;
  acc.personWaitMs.push(...waits.waitMs);
  if (run.state === 'merged' && waits.waits === 0) acc.mergedWithoutPerson += 1;
}

function attributeImplementingRun(
  acc: GroupAccumulator,
  run: OutcomeRun,
  cost: number | null,
): void {
  acc.isImplementing = true;
  attributeCost(acc, run, cost);
  acc.agentFixes.push(run.metrics.agentFixes);
  acc.ciRedRounds += run.metrics.ciRed;
  if (run.reviews.length > 0) {
    acc.firstReviewTotal += 1;
    if (reviewPassed(run.reviews[0]!)) acc.firstReviewPassed += 1;
  }
  if (run.state !== 'merged') return;
  acc.mergedRuns += 1;
  const start = Date.parse(run.admittedAt ?? run.startedAt);
  const end = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
    acc.timeToMergeMs.push(end - start);
  }
}

function matchesImplementingEntry(
  entry: OutcomeRun['stepOptions'][number],
  implementing: OutcomeRun['stepOptions'][number] | null,
): boolean {
  if (!implementing) return false;
  return (
    entry.stepId === implementing.stepId &&
    entry.provider === implementing.provider &&
    entry.model === implementing.model
  );
}

function attributeScores(acc: GroupAccumulator, scores: readonly FactoryScoreRecord[]): void {
  for (const record of scores) {
    if (record.state !== 'scored' || record.passed === null) continue;
    const tally = acc.scorerTotals.get(record.scorerName) ?? {
      merged: { scored: 0, passed: 0 },
      notMerged: { scored: 0, passed: 0 },
    };
    // A grade of a run that did not merge is never added into the merged share.
    const bucket = record.gradedState === 'merged' ? tally.merged : tally.notMerged;
    bucket.scored += 1;
    if (record.passed) bucket.passed += 1;
    acc.scorerTotals.set(record.scorerName, tally);
  }
}

function accumulateAgentSteps(
  groups: Map<string, GroupAccumulator>,
  run: OutcomeRun,
  timings: readonly FactoryStepTiming[],
  flowVersion: string | null,
  runScores: readonly FactoryScoreRecord[],
  cost: number | null,
  gateRecords: readonly FactoryGateOutcomeRecord[],
  mergeCheck: MergeOutcome | undefined,
): void {
  const implementing = implementingStepOf(run);
  const stepAgents = countAgentsPerStep(run);
  const attributedTimings = new Set<string>();
  let attributedRun = false;

  for (const entry of run.stepOptions) {
    const acc = getOrCreateGroup(
      groups,
      entry.stepId,
      entry.provider,
      entry.model,
      run.flowSource,
      flowVersion,
      false,
    );
    const isNewRun = !acc.runIds.has(run.id);
    acc.runIds.add(run.id);

    if (!attributedTimings.has(entry.stepId) && stepAgents.get(entry.stepId) === 1) {
      attributedTimings.add(entry.stepId);
      acc.stepDurationsMs.push(...completedDurations(timings, entry.stepId));
    }

    if (!attributedRun && isNewRun && matchesImplementingEntry(entry, implementing)) {
      attributedRun = true;
      attributeImplementingRun(acc, run, cost);
      attributePersonWaits(acc, run, gateRecords);
      attributeMergeCheck(acc, run, mergeCheck);
      attributeScores(acc, runScores);
    }
  }
}

function groupRoleThreadsByAgent(threads: OutcomeRun['roleThreads']): Map<string, RoleAgentBucket> {
  const byAgent = new Map<string, RoleAgentBucket>();
  for (const entry of threads) {
    const provider = entry.provider ?? null;
    const model = provider !== null ? (entry.model ?? null) : null;
    const key = `${provider ?? ''}\0${model ?? ''}`;
    let bucket = byAgent.get(key);
    if (!bucket) {
      bucket = { provider, model, threadIds: new Set() };
      byAgent.set(key, bucket);
    }
    bucket.threadIds.add(entry.threadId);
  }
  return byAgent;
}

function recordTriageVerdict(
  acc: GroupAccumulator,
  run: OutcomeRun,
  threadIds: Set<string> | null,
  singleBucket: boolean,
): void {
  if (!run.triage) return;
  const matches =
    threadIds === null ||
    !run.triage.threadId ||
    threadIds.has(run.triage.threadId) ||
    singleBucket;
  if (!matches) return;
  const decision = run.triage.decision;
  acc.verdicts[decision] = (acc.verdicts[decision] ?? 0) + 1;
}

function recordReviewVerdicts(
  acc: GroupAccumulator,
  run: OutcomeRun,
  threadIds: Set<string> | null,
  singleBucket: boolean,
): void {
  for (const review of run.reviews) {
    const matches =
      threadIds === null ||
      (review.threadId !== undefined && threadIds.has(review.threadId)) ||
      (review.threadId === undefined && singleBucket);
    if (!matches) continue;
    const label = reviewPassed(review) ? 'pass' : 'fail';
    acc.verdicts[label] = (acc.verdicts[label] ?? 0) + 1;
  }
}

function recordRoleOutcome(
  acc: GroupAccumulator,
  run: OutcomeRun,
  role: 'triage' | 'review',
  threadIds: Set<string> | null,
  singleBucket: boolean,
): void {
  if (role === 'triage') {
    recordTriageVerdict(acc, run, threadIds, singleBucket);
  } else {
    recordReviewVerdicts(acc, run, threadIds, singleBucket);
  }
}

function accumulateRecordedRole(
  groups: Map<string, GroupAccumulator>,
  run: OutcomeRun,
  role: 'triage' | 'review',
  threads: OutcomeRun['roleThreads'],
  roleTimings: number[],
  flowVersion: string | null,
  threadCosts: ReadonlyMap<string, number> | undefined,
): void {
  const buckets = groupRoleThreadsByAgent(threads);
  const single = buckets.size === 1;
  for (const bucket of buckets.values()) {
    const acc = getOrCreateGroup(
      groups,
      role,
      bucket.provider,
      bucket.model,
      run.flowSource,
      flowVersion,
      true,
    );
    acc.runIds.add(run.id);
    for (const threadId of bucket.threadIds) {
      const cost = threadCosts?.get(threadId) ?? 0;
      if (cost > 0) acc.costs.push(cost);
    }
    if (single) acc.stepDurationsMs.push(...roleTimings);
    recordRoleOutcome(acc, run, role, bucket.threadIds, single);
  }
}

function accumulateOneRole(
  groups: Map<string, GroupAccumulator>,
  run: OutcomeRun,
  role: 'triage' | 'review',
  timings: readonly FactoryStepTiming[],
  flowVersion: string | null,
  threadCosts?: ReadonlyMap<string, number>,
): void {
  const threads = run.roleThreads.filter((entry) => entry.role === role);
  const roleTimings = completedDurations(timings, role);

  if (threads.length > 0) {
    accumulateRecordedRole(groups, run, role, threads, roleTimings, flowVersion, threadCosts);
    return;
  }

  const hasResult = role === 'triage' ? run.triage !== null : run.reviews.length > 0;
  if (!hasResult && roleTimings.length === 0) return;

  const acc = getOrCreateGroup(groups, role, null, null, run.flowSource, flowVersion, true);
  acc.runIds.add(run.id);
  acc.stepDurationsMs.push(...roleTimings);
  recordRoleOutcome(acc, run, role, null, true);
}

function implementingFigures(acc: GroupAccumulator) {
  if (!acc.isImplementing) {
    return {
      firstReviewPassed: null,
      firstReviewTotal: 0,
      firstReviewPassRate: null,
      meanAgentFixes: null,
      ciRedRounds: null,
      mergedRuns: null,
      medianTimeToMergeMs: null,
    };
  }
  const fixesCount = acc.agentFixes.length;
  return {
    firstReviewPassed: acc.firstReviewPassed,
    firstReviewTotal: acc.firstReviewTotal,
    firstReviewPassRate:
      acc.firstReviewTotal > 0 ? acc.firstReviewPassed / acc.firstReviewTotal : null,
    meanAgentFixes:
      fixesCount > 0 ? acc.agentFixes.reduce((sum, n) => sum + n, 0) / fixesCount : null,
    ciRedRounds: acc.ciRedRounds,
    mergedRuns: acc.mergedRuns,
    medianTimeToMergeMs: medianOf(acc.timeToMergeMs),
  };
}

function scorerSummariesOf(acc: GroupAccumulator): FactoryScorerSummary[] | undefined {
  if (acc.scorerTotals.size === 0) return undefined;
  return [...acc.scorerTotals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([scorerName, { merged, notMerged }]) => ({
      scorerName,
      scored: merged.scored,
      passed: merged.passed,
      passRate: merged.scored > 0 ? merged.passed / merged.scored : null,
      ...(notMerged.scored > 0 && {
        notMerged: { ...notMerged, passRate: notMerged.passed / notMerged.scored },
      }),
    }));
}

function costFigures(acc: GroupAccumulator) {
  const total = acc.costs.reduce((sum, cost) => sum + cost, 0);
  const has = acc.costs.length > 0;
  return {
    costTotalUsd: has ? total : null,
    costMeanUsd: has ? total / acc.costs.length : null,
    costPerMergedRunUsd:
      acc.isImplementing && acc.mergedWithCost > 0 ? total / acc.mergedWithCost : null,
    withCost: acc.costs.length,
  };
}

function personWaitFigures(acc: GroupAccumulator) {
  const recorded = acc.isImplementing && acc.personWaitRuns > 0;
  return {
    meanPersonWaits: recorded ? acc.personWaits / acc.personWaitRuns : null,
    medianPersonWaitMs: recorded ? medianOf(acc.personWaitMs) : null,
    mergedWithoutPerson: recorded ? acc.mergedWithoutPerson : null,
    personWaitRuns: acc.personWaitRuns,
  };
}

function toOutcomeGroup(acc: GroupAccumulator): FactoryOutcomeGroup {
  const hasVerdicts = acc.isRole && Object.keys(acc.verdicts).length > 0;
  const scores = scorerSummariesOf(acc);
  const group: FactoryOutcomeGroup = {
    step: acc.step,
    provider: acc.provider,
    model: acc.model,
    flowSource: acc.flowSource,
    flowVersion: acc.flowVersion,
    runs: acc.runIds.size,
    ...implementingFigures(acc),
    medianStepDurationMs: medianOf(acc.stepDurationsMs),
    verdicts: hasVerdicts ? { ...acc.verdicts } : null,
    ...costFigures(acc),
    ...personWaitFigures(acc),
  };
  if (scores) group.scores = scores;
  const durability = acc.isImplementing ? durabilityFiguresOf(acc.mergeChecks) : null;
  if (durability) group.durability = durability;
  return group;
}

/** One calendar period the breakdown covers instead of a rolling window. */
export interface OutcomeRange {
  period: FactoryOutcomePeriod;
  /** Inclusive start and exclusive end, ms UTC. */
  from: number;
  to: number;
}

function isWindow(
  selection: FactoryOutcomesWindow | OutcomeRange,
): selection is FactoryOutcomesWindow {
  return FACTORY_OUTCOMES_WINDOWS.some((days) => days === selection);
}

function inSelection(
  run: OutcomeRun,
  selection: FactoryOutcomesWindow | OutcomeRange,
  now: number,
): boolean {
  const started = Date.parse(run.startedAt);
  if (!Number.isFinite(started)) return false;
  if (isWindow(selection)) {
    return started >= now - selection * DAY_MS && started <= now;
  }
  return started >= selection.from && started < selection.to;
}

function emptyResponse(selection: FactoryOutcomesWindow | OutcomeRange): FactoryOutcomesResponse {
  if (isWindow(selection)) return { windowDays: selection, totalRuns: 0, groups: [] };
  return {
    windowDays: null,
    range: {
      period: selection.period,
      start: new Date(selection.from).toISOString(),
      end: new Date(selection.to).toISOString(),
    },
    totalRuns: 0,
    groups: [],
  };
}

export function summarizeOutcomes(
  runs: readonly OutcomeRun[],
  timingsByRun: ReadonlyMap<string, readonly FactoryStepTiming[]>,
  selection: FactoryOutcomesWindow | OutcomeRange,
  now: number = Date.now(),
  scoresByRun?: ReadonlyMap<string, readonly FactoryScoreRecord[]>,
  extras: OutcomeExtras = {},
): FactoryOutcomesResponse {
  const selected = runs.filter((run) => inSelection(run, selection, now));
  const empty = emptyResponse(selection);
  if (selected.length === 0) return empty;

  const groups = new Map<string, GroupAccumulator>();
  for (const run of selected) {
    const timings = timingsByRun.get(run.id) ?? [];
    const runScores = scoresByRun?.get(run.id) ?? [];
    const flowVersion = flowVersionOf(run);
    const cost = extras.runCosts?.get(run.id) ?? null;
    const gateRecords = extras.gateRecords?.get(run.id) ?? [];
    const mergeCheck = extras.mergeChecks?.get(run.id);
    accumulateAgentSteps(
      groups,
      run,
      timings,
      flowVersion,
      runScores,
      cost,
      gateRecords,
      mergeCheck,
    );
    accumulateOneRole(groups, run, 'triage', timings, flowVersion, extras.threadCosts);
    accumulateOneRole(groups, run, 'review', timings, flowVersion, extras.threadCosts);
  }

  return {
    ...empty,
    totalRuns: selected.length,
    groups: [...groups.values()].map(toOutcomeGroup).sort(compareGroups),
  };
}

/**
 * The run-level figures of a set of runs taken as one group (a period of a
 * series, openspec factory-outcomes-over-time D3), with the same per-run
 * arithmetic as an implementing group of the breakdown. Null for no runs.
 */
export function summarizeRunSet(
  runs: readonly OutcomeRun[],
  scoresByRun?: ReadonlyMap<string, readonly FactoryScoreRecord[]>,
  extras: OutcomeExtras = {},
): FactoryOutcomeFigures | null {
  if (runs.length === 0) return null;
  const acc = getOrCreateGroup(new Map(), '', null, null, null, null, false);
  for (const run of runs) {
    acc.runIds.add(run.id);
    attributeImplementingRun(acc, run, extras.runCosts?.get(run.id) ?? null);
    attributePersonWaits(acc, run, extras.gateRecords?.get(run.id) ?? []);
    attributeMergeCheck(acc, run, extras.mergeChecks?.get(run.id));
    attributeScores(acc, scoresByRun?.get(run.id) ?? []);
  }
  const implementing = implementingFigures(acc);
  const scores = scorerSummariesOf(acc);
  const durability = durabilityFiguresOf(acc.mergeChecks);
  return {
    runs: acc.runIds.size,
    mergedRuns: acc.mergedRuns,
    firstReviewPassed: acc.firstReviewPassed,
    firstReviewTotal: acc.firstReviewTotal,
    firstReviewPassRate: implementing.firstReviewPassRate,
    meanAgentFixes: implementing.meanAgentFixes,
    ciRedRounds: acc.ciRedRounds,
    medianTimeToMergeMs: implementing.medianTimeToMergeMs,
    ...costFigures(acc),
    ...personWaitFigures(acc),
    ...(durability && { durability }),
    ...(scores && { scores }),
  };
}
