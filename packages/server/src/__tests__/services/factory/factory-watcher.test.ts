import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import {
  createRepoGithub,
  type CiState,
  type FailingCheck,
  type IssueBlocker,
  type PullRequestFile,
} from '@funny/core/github-app';
/**
 * Issue factory watcher: scheduling, admission (dedup + concurrency), running
 * the factory's flow as the enabler (agent step → pull request → CI → merge),
 * and resuming a run after a restart — fake GitHub + fake launcher + fake
 * poll + scripted thread outcomes, real test DB.
 */
import { CI_BLOCKED_REASON, CI_COMMIT_CHECKED } from '@funny/shared/ci-blocked-cause';
import { approvalGapFor, type FactoryWaitReason } from '@funny/shared/contracts/factory';
import {
  factoryRunActiveWait,
  NO_FACTORY_RUN_WAIT_CONTEXT,
} from '@funny/shared/contracts/factory-run-waits';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { NO_CHANGE_LINE } from '../../../services/factory/engine/factory-action-provider.js';
import { FINDINGS_INSTRUCTION } from '../../../services/factory/engine/factory-action-provider/shared.js';
import { noteOwnerFollowUp } from '../../../services/factory/engine/factory-follow-ups.js';
import {
  createFactoryRunControl,
  onFactoryThreadTerminal,
} from '../../../services/factory/engine/factory-run-control.js';
import {
  type CreatePoll,
  MAX_ATTEMPTS,
  rescheduleFactory,
  scheduledFactoryCount,
  startFactoryWatcher,
  stopFactoryWatcher,
} from '../../../services/factory/engine/factory-watcher.js';
import type {
  FactoryGithubPort,
  FactoryIssue,
} from '../../../services/factory/github/factory-github.js';
import type {
  FactoryMergeOutcome,
  FactoryProofCheck,
  FactoryReplacedBy,
} from '../../../services/factory/github/factory-pull-requests.js';
import { createFactoryRepoReads } from '../../../services/factory/github/factory-repo-reads.js';
import { prNumberOf } from '../../../services/factory/host/index.js';
import { createFactoryLanesRepository } from '../../../services/factory/lanes/factory-lanes.js';
import { roleOfThreadTitle } from '../../../services/factory/role-runner/index.js';
import {
  createFactoryRunsRepository,
  factoryRunBranch,
  REOPENED_STEP,
  type FactoryRunView,
} from '../../../services/factory/runs/factory-runs.js';
import { createAccountPausesRepository } from '../../../services/factory/runs/index.js';
import {
  createFactorySettingsService,
  listEnabledFactories,
} from '../../../services/factory/settings/factory-settings.js';
import { createFactoryTriggersRepository } from '../../../services/factory/settings/factory-triggers.js';
import type { StartThreadInput } from '../../../services/runner-thread-launcher.js';
import { createWorkflowJournalRepository } from '../../../services/workflow-engine/journal-repository.js';
import { accountEvent, sendAccountEvent } from '../../helpers/account-usage-event.js';
import {
  fakeFetch,
  launchedThread,
  passingProof,
  present,
  passingReview,
  proofReadyFlowFiles,
  upToDateSteps,
  runnerOffline,
  unusedRunnerPorts,
  type LaunchResult,
} from '../../helpers/builders-services.js';
import {
  seedAutomation,
  createTestDb,
  seedMessage,
  seedProject,
  seedProjectMember,
  seedThread,
  seedUser,
} from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;

const ports = unusedRunnerPorts();

const originalStartWatcher = startFactoryWatcher;
const startWatcherWithProof: typeof startFactoryWatcher = (d) =>
  originalStartWatcher({
    proof: passingProof,
    steps: upToDateSteps,
    lastThreadMessage: passingReview,
    ...d,
  });

/** Fake poll: captures each factory's tick so the test can fire it. */
function fakePoll() {
  const ticks: Array<() => Promise<void>> = [];
  const createPoll: CreatePoll = (onTick) => {
    ticks.push(onTick);
    return { stop: () => {} };
  };
  return { ticks, createPoll };
}

/** Reviewer threads the fake launchers started, across a test file (unique thread ids). */
let reviewerThreads = 0;

/**
 * A read-only agent's launch, the reviewer's or triage's (change
 * factory-agent-roles): a thread row that already
 * completed, so the real thread wait sees it finished; `passingReview` is what
 * it says. Kept out of `calls`, which count the implementing agent's launches.
 */
/** The id prefix of a role thread the fake launcher starts, by role. */
const LAUNCHED_KIND: Record<string, string> = { triage: 'tri', spec: 'spec' };

function launchReviewer(input: StartThreadInput): LaunchResult {
  const title = String(input.body.title);
  const kind = LAUNCHED_KIND[roleOfThreadTitle(title) ?? 'review'] ?? 'rev';
  const id = `${kind}-${++reviewerThreads}`;
  seedThread(testDb.db, {
    id,
    projectId: String(input.body.projectId),
    userId: input.userId,
    title: String(input.body.title),
    status: 'completed',
    source: 'factory',
  });
  return launchedThread(id);
}

/** The implementing agent's launch (`[Factory] #N …`), not a read-only agent's. */
const isImplementerLaunch = (input: StartThreadInput) =>
  String(input.body.title).startsWith('[Factory] ');

const isReviewerLaunch = (input: StartThreadInput) =>
  /^\[Factory (review|triage|spec)\]/.test(String(input.body.title));

/** Fake launcher recording calls; succeeds with a thread id per call. */
function fakeLauncher(result: 'ok' | 'offline' = 'ok') {
  const calls: StartThreadInput[] = [];
  const launch = async (input: StartThreadInput): Promise<LaunchResult> => {
    if (result === 'ok' && isReviewerLaunch(input)) return launchReviewer(input);
    calls.push(input);
    return result === 'ok' ? launchedThread(`t-${calls.length}`) : runnerOffline('offline');
  };
  return { calls, launch };
}

interface GithubScript {
  /** Issues opened from this many on fail (a split whose later parts cannot be opened). */
  createIssueFailsFrom?: number;
  /** The default branch's `.funny/workflows/*` files, by path. */
  files?: Record<string, string>;
  /** No repository copy of `issue-to-merge`: the built-in flow, which has no proof rules. */
  builtInFlow?: boolean;
  /** Whether the agent opened its pull request. */
  pr?: boolean;
  /** CI answers in order; the last one repeats. */
  ci?: CiState | CiState[];
  merge?: FactoryMergeOutcome;
  /** While set, a merge call waits for it before answering. */
  mergeHold?: () => Promise<void>;
  /** Each issue's blockers (GitHub's "blocked by"); an issue absent here has none. */
  blockers?: Record<number, IssueBlocker[] | 'unreadable'>;
  /** Issues GitHub reports as closed. */
  closed?: number[];
  /** The checks of the base branch (default: green). */
  baseCi?: CiState;
  /** Per-branch CI checks override (falls back to `baseCi`, then green). */
  baseCiByBranch?: Record<string, CiState>;
  /** The host can run a base commit's failed checks again: what was asked, and whether each had passed on it. */
  baseReruns?: { asked: string[][]; passed: boolean };
  /** The factory's "merge into" branch as GitHub reads resolve it now (default `main`). */
  mergeInto?: { branch: string };
  /** The commit each merged pull request made, by number. */
  mergeCommits?: Record<number, string>;
  /** The branches that contain each commit. */
  contains?: Record<string, string[]>;
  /** The repository as a lane sync sees it: branch heads. With it, the factory syncs its lanes. */
  laneSync?: {
    heads: Record<string, string>;
    /** Every sync merge conflicts. */
    conflict?: boolean;
    /** Only the sync merges into these scratch branches conflict (mutable by the test). */
    conflictOn?: string[];
    /** The sync pull request opened from each scratch branch (default 77). */
    prNumbers?: Record<string, number>;
  };
  /** GitHub refuses to close an issue. */
  closeRefused?: boolean;
  /** GitHub refuses to make a branch. */
  branchesRefused?: boolean;
  /** Branches GitHub does not have (issue #604); read when asked, so a test may change it. */
  missingBranches?: string[];
  /** Whether a branch exists cannot be read from GitHub. */
  branchesUnreadable?: boolean;
  /** Each issue's labels as GitHub reads the issue back. */
  labels?: Record<number, string[]>;
  /** When each issue last changed (GitHub's `updated_at`); an absent one never changed. */
  updated?: Record<number, string>;
  /** Each pull request's state, by number; an absent one is open. */
  prStates?: Record<number, 'open' | 'merged' | 'closed'>;
  /** The port reads many pull requests in one request (`pullStates`), recorded in `pullReads`. */
  batchPullReads?: boolean;
  /** The batch read of pull requests fails while set (GitHub does not answer). */
  pullStatesUnread?: boolean;
  /** What the batch read of blocked checks answers for each pull request (default pending). */
  blockedCi?: CiState | 'unread';
  /** What re-running blocked checks answers: workflow runs asked (default 1), or GitHub's failure. */
  rerun?: number | 'forbidden' | 'transient';
  /** The pull request on each branch in any state (lookups with `state: 'all'`). */
  branchPrs?: Record<string, { number: number; url: string }>;
  /** Whether the run's branch has commits the default branch does not (default true). */
  branchAhead?: boolean;
  /** A "no change" cleanup finds unsaved work in the run's worktree and keeps it. */
  unsavedWork?: boolean;
  /** The pull request's head now (default `sha-head`, auto-merge off). */
  head?: { sha: string; autoMerge: boolean };
  /** The files the pull request changes (default none). */
  changed?: PullRequestFile[];
  /** GitHub does not answer for issues. */
  issuesUnreadable?: boolean;
  /** How many times publishing the proof check fails before it works. */
  publishFailures?: number;
  /** Taking back a pull request's auto-merge; without it, nothing is taken back. */
  cancelMerge?: (number: number) => void;
}

/** Fake GitHub side: a fixed repo and issue list, plus a scripted pull request. */
/** The fake GitHub port, with what the test reads back. */
type FakeGithub = FactoryGithubPort & {
  fileReads: string[];
  merges: number;
  comments: Array<{ issue: number; body: string }>;
  /** Label swaps on issues (a run that ended with no change). */
  relabels: Array<{ issue: number; remove?: string; add?: string }>;
  checks: FactoryProofCheck[];
  prLookups: Array<{ branch: string; state: string }>;
  /** Pull requests read one by one (`prState`), and each batch read (`pullStates`). */
  pullReads: Array<number | number[]>;
  /** Pull requests whose CI was read one by one (`ciState`), and each batch read (`blockedCiStates`). */
  ciReads: Array<number | number[]>;
  /** Issues opened (a split's parts), numbered from 100. */
  created: Array<{ number: number; title: string; body: string }>;
  /** Pull requests closed as replaced, with what replaced them and who closed them. */
  closedReplaced: Array<{ number: number; by: FactoryReplacedBy; origin?: string }>;
  /** What each read of "the base branch" answered, in order. */
  baseBranches: string[];
  /** Branches the factory asked to exist (a lane's), in order. */
  ensuredBranches: string[];
  /** The base each of those branches was to be cut from; null: the factory's own. */
  ensuredFrom: Array<string | null>;
  /** How many times a merged pull request's commit was read. */
  mergeCommitReads: number;
  /** What a lane sync did to branches and pull requests, in order. */
  syncCalls: string[];
  /** Issues the factory closed. */
  closedIssues: number[];
};

function fakeGithub(
  repo: string | null,
  issues: FactoryIssue[],
  script: GithubScript = {},
): FakeGithub {
  const answers: CiState[] = [script.ci ?? { kind: 'green' }].flat();
  let looks = 0;
  let publishFailures = script.publishFailures ?? 0;
  const batchPullStates = (_owner: unknown, numbers: readonly number[]) => {
    port.pullReads.push([...numbers]);
    if (script.pullStatesUnread)
      return errAsync({ kind: 'not-installed' as const, message: 'GitHub answered 502' });
    return okAsync(
      new Map(
        numbers.map((n) => [
          n,
          {
            state: script.prStates?.[n] ?? ('open' as const),
            sha: 'sha-head',
            autoMerge: false,
            ...script.head,
            baseRef: 'main',
          },
        ]),
      ),
    );
  };
  const port: FakeGithub = {
    fileReads: [],
    merges: 0,
    comments: [],
    relabels: [],
    checks: [],
    prLookups: [],
    pullReads: [],
    ciReads: [],
    created: [],
    closedReplaced: [],
    baseBranches: [],
    ensuredBranches: [],
    ensuredFrom: [],
    syncCalls: [],
    closedIssues: [],
    closeIssue: (_reader: unknown, number: number) => {
      if (script.closeRefused)
        return errAsync({ kind: 'forbidden' as const, message: 'GitHub answered 403' });
      port.closedIssues.push(number);
      return okAsync(undefined);
    },
    mergeCommitReads: 0,
    mergeCommit: (_reader: unknown, number: number) => {
      port.mergeCommitReads += 1;
      return okAsync(script.mergeCommits?.[number] ?? null);
    },
    branchContains: (_reader: unknown, branch: string, sha: string) =>
      okAsync(script.contains?.[sha]?.includes(branch) ?? false),
    branchExists: (_reader: unknown, branch: string) =>
      script.branchesUnreadable
        ? errAsync({ kind: 'transient' as const, message: 'GitHub answered 502' })
        : okAsync(!script.missingBranches?.includes(branch)),
    ensureBranch: (reader: { baseBranch?: string | null }, branch: string) => {
      if (script.branchesRefused)
        return errAsync({ kind: 'forbidden' as const, message: 'GitHub answered 403' });
      const existed = port.ensuredBranches.includes(branch);
      port.ensuredBranches.push(branch);
      port.ensuredFrom.push(reader.baseBranch ?? null);
      return okAsync(existed ? ('exists' as const) : ('created' as const));
    },
    listIssues: () => okAsync({ issues: [], nextCursor: null }),
    editLabels: () => okAsync(undefined),
    reopenIssue: () => okAsync(undefined),
    resolveRepo: async () => repo,
    createIssue: (_reader: unknown, issue: { title: string; body: string }) => {
      if (
        script.createIssueFailsFrom !== undefined &&
        port.created.length >= script.createIssueFailsFrom
      ) {
        return errAsync({ kind: 'transient' as const, message: 'GitHub answered 502' });
      }
      const number = 100 + port.created.length;
      port.created.push({ number, ...issue });
      return okAsync({ number, url: `u/${number}` });
    },
    // An issue whose label was taken off is no longer listed, as on GitHub.
    listReadyIssues: () =>
      okAsync(issues.filter((i) => !port.relabels.some((r) => r.issue === i.number && r.remove))),
    getIssue: (_reader: unknown, number: number) =>
      script.issuesUnreadable
        ? errAsync({ kind: 'transient' as const, message: 'GitHub answered 500' })
        : okAsync({
            number,
            // A listed issue reads back as listed: a labelled issue is admitted from the queue.
            title: issues.find((i) => i.number === number)?.title ?? `Issue ${number}`,
            url: issues.find((i) => i.number === number)?.url ?? `u/${number}`,
            state: script.closed?.includes(number) ? ('closed' as const) : ('open' as const),
            pullRequest: false,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: script.updated?.[number] ?? '2026-01-01T00:00:00Z',
            labels: script.labels?.[number],
          }),
    // Through `port.getIssue`, so a test that replaces it changes both.
    getIssues: (reader, numbers) =>
      ResultAsync.fromSafePromise(
        Promise.all(numbers.map(async (n) => ({ n, read: await port.getIssue(reader, n) }))),
      ).map((all) => new Map(all.flatMap(({ n, read }) => (read.isOk() ? [[n, read.value]] : [])))),
    dependencies: {
      blockers: (_reader: unknown, number: number) => {
        const blockers = script.blockers?.[number] ?? [];
        return blockers === 'unreadable'
          ? errAsync({ kind: 'transient' as const, message: 'GitHub answered 500' })
          : okAsync(blockers);
      },
      addBlocker: () => okAsync(undefined),
      removeBlocker: () => okAsync(undefined),
    },
    subIssues: null,
    listDefaultBranchDir: (_reader: unknown, path: string, kind: 'file' | 'dir' = 'file') => {
      const prefix = path.endsWith('/') ? path : `${path}/`;
      const entries = Object.keys(script.files ?? {})
        .filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length));
      // Like GitHub's contents listing: the files, or the subdirectories.
      const names =
        kind === 'file'
          ? entries.filter((name) => !name.includes('/'))
          : [...new Set(entries.filter((name) => name.includes('/')).map((n) => n.split('/')[0]!))];
      return okAsync(names);
    },
    readDefaultBranchFile: (_reader: unknown, path: string) => {
      port.fileReads.push(path);
      const repoFlows = script.builtInFlow ? {} : proofReadyFlowFiles();
      return okAsync({ ...repoFlows, ...script.files }[path] ?? null);
    },
    defaultBranchHead: () => okAsync({ branch: 'main', sha: 'head-sha' }),
    listFolderAt: () => okAsync(null),
    proposeFile: () =>
      errAsync({ kind: 'invalid' as const, message: 'the factory proposes no file' }),
    readFileAt: (_reader: unknown, path: string) => {
      port.fileReads.push(path);
      const repoFlows = script.builtInFlow ? {} : proofReadyFlowFiles();
      return okAsync({ ...repoFlows, ...script.files }[path] ?? null);
    },
    branchAhead: () => okAsync(script.branchAhead ?? true),
    // As in `factory-github.ts`: a run's recorded base wins over the factory's setting.
    defaultBranch: (reader: { baseBranch?: string | null }) => {
      const branch = reader.baseBranch || script.mergeInto?.branch || 'main';
      port.baseBranches.push(branch);
      return okAsync(branch);
    },
    mayWrite: () => okAsync(true),
    branchState: (_reader: unknown, branch: string) =>
      okAsync({
        sha: 'base-sha',
        ci: script.baseCiByBranch?.[branch] ?? script.baseCi ?? { kind: 'green' as const },
      }),
    ...(script.baseReruns && {
      passedElsewhere: (_reader: unknown, _sha: string, checks: FailingCheck[]) =>
        okAsync(script.baseReruns?.passed ? checks : []),
      rerunFailedChecks: (_reader: unknown, checks: FailingCheck[]) => {
        script.baseReruns?.asked.push(checks.map(({ name }) => name));
        return okAsync(undefined);
      },
    }),
    // Merge commits whose checks are unknown: every recent merge stays a suspect.
    mergeCommitState: () => okAsync(null),
    issueText: (_reader: unknown, issue: number) =>
      okAsync({ title: `Issue ${issue}`, body: `The text of issue ${issue}.`, comments: [] }),
    revertPullRequest: () => okAsync({ url: 'https://github.com/o/r/pull/99', number: 99 }),
    activitySince: () => okAsync({ reopenedAt: null, referencedBy: [] }),
    commitsSince: () => okAsync([]),
    relabelIssue: (_reader: unknown, issue: number, labels: { remove?: string; add?: string }) => {
      port.relabels.push({ issue, ...labels });
      return okAsync(undefined);
    },
    commentOnIssue: (_reader: unknown, issue: number, body: string) => {
      port.comments.push({ issue, body });
      return okAsync(undefined);
    },
    findPullRequest: (_reader: unknown, branch: string, state: 'open' | 'all' = 'open') => {
      port.prLookups.push({ branch, state });
      if (state === 'all') return okAsync(script.branchPrs?.[branch] ?? null);
      return okAsync(
        script.pr === false ? null : { number: 9, url: 'https://github.com/o/r/pull/9' },
      );
    },
    pullRequests: {
      prState: (pr: { number: number }) => {
        port.pullReads.push(pr.number);
        return okAsync(script.prStates?.[pr.number] ?? 'open');
      },
      closeReplaced: (
        pr: { number: number },
        by: FactoryReplacedBy,
        origin?: 'user' | 'system',
      ) => {
        port.closedReplaced.push({ number: pr.number, by, origin });
        return okAsync({ kind: 'closed' as const, branchDeleted: true });
      },
      changedFiles: () => okAsync({ files: script.changed ?? [], truncated: false }),
      publishReview: () => okAsync({ status: true }),
      baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
      updateBranch: () => okAsync({ kind: 'updating' as const }),
      commitParents: () => okAsync([]),
      baseChanges: () => okAsync({ commits: [], files: [] }),
      queue: {
        required: () => okAsync(false),
        enqueue: () => okAsync({ kind: 'queued' as const }),
        state: () => okAsync({ kind: 'merged' as const, position: null }),
      },
      pullHead: () =>
        okAsync({ sha: 'sha-head', autoMerge: false, ...script.head, baseRef: 'main' }),
      publishProofCheck: (_pr: unknown, check: FactoryProofCheck) => {
        if (publishFailures-- > 0) {
          return errAsync({ kind: 'not-installed' as const, message: 'GitHub answered 502' });
        }
        port.checks.push(check);
        return okAsync(undefined);
      },
      cancelMerge: (pr: { number: number }) => {
        script.cancelMerge?.(pr.number);
        return okAsync('cancelled' as const);
      },
      ciState: (pr: { number: number }) => {
        port.ciReads.push(pr.number);
        return okAsync(answers[Math.min(looks++, answers.length - 1)]!);
      },
      merge: () => {
        port.merges++;
        const outcome =
          script.merge ?? ({ kind: 'merged', method: 'squash', branchDeleted: true } as const);
        const hold = script.mergeHold;
        return hold ? ResultAsync.fromSafePromise(hold().then(() => outcome)) : okAsync(outcome);
      },
    },
  };
  const laneSync = script.laneSync;
  if (laneSync) {
    port.laneBranches = () => ({
      branchHead: (branch: string) => okAsync(laneSync.heads[branch] ?? null),
      branchContains: (_branch: string, sha: string) =>
        okAsync(script.contains?.[sha]?.includes(_branch) ?? false),
      resetBranch: (branch: string, sha: string) => {
        port.syncCalls.push(`reset ${branch} ${sha}`);
        return okAsync(undefined);
      },
      mergeInto: (branch: string, sha: string) => {
        port.syncCalls.push(`merge ${sha} into ${branch}`);
        const conflicts = laneSync.conflict || laneSync.conflictOn?.includes(branch);
        return okAsync(conflicts ? ('conflict' as const) : ('merged' as const));
      },
      openPullRequest: (input: { head: string; base: string }) => {
        port.syncCalls.push(`pr ${input.head} -> ${input.base}`);
        return okAsync(laneSync.prNumbers?.[input.head] ?? 77);
      },
      deleteBranch: () => okAsync(undefined),
      ownCommits: () => okAsync([]),
      pickedCommits: () => okAsync(new Set<string>()),
      cherryPick: () => okAsync('empty' as const),
    });
  }
  if (script.batchPullReads) {
    port.pullRequests.rerunBlockedChecks = () => {
      const rerun = script.rerun ?? 1;
      return typeof rerun === 'number'
        ? okAsync(rerun)
        : errAsync({ kind: 'github-error' as const, message: 'GitHub refused', failure: rerun });
    };
    port.pullRequests.pullStates = batchPullStates;
    port.pullRequests.blockedCiStates = (_owner: unknown, numbers: readonly number[]) => {
      port.ciReads.push([...numbers]);
      const ci = script.blockedCi ?? { kind: 'pending' as const };
      if (ci === 'unread')
        return errAsync({ kind: 'not-installed' as const, message: 'GitHub answered 502' });
      return okAsync(new Map(numbers.map((n): [number, CiState] => [n, ci])));
    };
  }
  return port;
}

const resolveRuntime = async () => 'local' as const;

/** Agent threads that never finish until the watcher stops. */
const pendingThreads = async (threadId: string, signal: AbortSignal) => {
  // The triage agent finishes (its answer is `passingReview`'s): what never
  // finishes is the work that follows it.
  if (threadId.startsWith('tri-')) return { status: 'completed' as const, output: '' };
  return new Promise<{ status: 'cancelled' }>((resolve) =>
    signal.addEventListener('abort', () => resolve({ status: 'cancelled' })),
  );
};

/** Agent threads that end at once with `status`. */
const finishedThreads = (status: 'completed' | 'failed') => async () => ({
  status,
  output: 'done',
});

/** Wait until the run of `factoryId` satisfies `done` (flows go on after the tick). */
async function eventually(
  factoryId: string,
  done: (run: FactoryRunView) => boolean,
): Promise<FactoryRunView> {
  for (let i = 0; i < 200; i++) {
    const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    if (run && done(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('the run never reached the expected state');
}

async function enableFactory(
  opts: {
    label?: string;
    maxConcurrent?: number;
    usageHoldPercent?: number;
    flowName?: string;
    mode?: 'manual' | 'automatic';
    stageLimits?: Record<string, number>;
    dependencies?: 'wait' | 'stack';
    laneLabelPrefix?: string;
    laneBranchPrefix?: string;
  } = {},
) {
  const settings = createFactorySettingsService();
  // Most tests admit labelled issues: automatic mode unless a test says otherwise.
  // One merge at a time: the batched merge queue has its own tests.
  const saved = await settings.save('alice', 'p1', {
    enabled: true,
    mode: 'automatic',
    batch: { size: 1, waitSeconds: 0 },
    // The lane tests name lanes `feature:<name>` on `feature/<name>`, the
    // prefixes a factory saved before D11 keeps; the defaults have their own test.
    laneLabelPrefix: 'feature:',
    laneBranchPrefix: 'feature/',
    ...opts,
  });
  if (saved.isErr()) throw new Error(saved.error.message);
  const factoryId = await settings.factoryId('alice', 'p1');
  if (factoryId.isErr() || !factoryId.value) throw new Error('no factory id');
  return factoryId.value;
}

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  for (const id of ['alice', 'bob']) seedUser(testDb.db, id);
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
});

afterEach(() => stopFactoryWatcher());

describe('factory watcher', () => {
  test('schedules only enabled factories', async () => {
    await enableFactory();
    // A disabled factory for another project is not scheduled.
    seedProject(testDb.db, { id: 'p2', userId: 'alice', path: '/repo2' });
    await createFactorySettingsService().save('alice', 'p2', { enabled: false });

    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: fakePoll().createPoll,
    });

    expect(scheduledFactoryCount()).toBe(1);
    expect((await listEnabledFactories()).map((f) => f.projectId)).toEqual(['p1']);
  });

  test('a labelled permanent issue of an automation is not admitted, the others are', async () => {
    const factoryId = await enableFactory();
    seedAutomation(testDb.db, { id: 'a', projectId: 'p1', userId: 'alice', permanentIssue: 7 });
    const poll = fakePoll();
    const issue = (number: number) => ({ number, title: `Issue ${number}`, url: `u/${number}` });
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', [issue(7), issue(8)]),
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime: async () => 'local' as const,
      waitThread: pendingThreads,
    });
    await poll.ticks[0]!();
    const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(runs.map((run) => run.issueNumber)).toEqual([8]);
  });

  test("a tick admits an open issue and starts its flow's agent step for the enabler", async () => {
    const factoryId = await enableFactory({ label: 'ready-for-agent' });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(1);
    expect(launcher.calls[0]!.userId).toBe('alice');
    // A local runtime runs the agent in a worktree, never in the enabler's checkout.
    expect(launcher.calls[0]!.body).toMatchObject({
      projectId: 'p1',
      mode: 'worktree',
      source: 'factory',
      // From the remote's default branch, whatever the enabler's checkout is on.
      baseBranch: 'main',
      baseFromRemote: true,
    });
    expect(launcher.calls[0]!.body.prompt).toContain('issue #7 of acme/repo');

    const runsResult = await createFactoryRunsRepository().list(factoryId);
    const runs = runsResult._unsafeUnwrap();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      issueNumber: 7,
      issueTitle: 'Fix it',
      state: 'working',
      currentStep: 'implement',
    });
    expect(runs[0]!.threadIds).toEqual(['t-1']);
  });

  // openspec factory-flow-step-options, 3.4: what ran, and from where.
  test('a run records its flow source and commit, and the options its agent step ran with', async () => {
    const factoryId = await enableFactory({ label: 'ready-for-agent' });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    // The flow was the repository's copy, read at the default branch's head.
    expect(run).toMatchObject({ flowSource: 'repository', flowCommit: 'head-sha' });
    expect(run!.stepOptions).toEqual([
      expect.objectContaining({
        stepId: 'implement',
        threadId: 't-1',
        permissionMode: 'autoEdit',
        thread: 'continue',
      }),
    ]);
    // What the thread was started with is what the run says it ran with.
    expect(launcher.calls[0]!.body).toMatchObject({
      provider: run!.stepOptions[0]!.provider,
      model: run!.stepOptions[0]!.model,
      permissionMode: 'autoEdit',
    });
  });

  test('a sandbox runtime is not downgraded to a local thread', async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime: async () => 'sandbox' as const,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
    expect((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap()).toHaveLength(0);
  });

  test("a sandbox runtime starts the agent in the enabler's sandbox, marked as the factory's", async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const sandboxCalls: Array<{ userId: string; body: Record<string, unknown> }> = [];
    const triageCalls: Array<Record<string, unknown>> = [];
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime: async () => 'sandbox' as const,
      waitThread: pendingThreads,
      launchSandbox: async (userId, body) => {
        // Triage reads untrusted issue text: it runs in the sandbox too.
        if (roleOfThreadTitle(String(body.title)) === 'triage') {
          triageCalls.push(body);
          return ok({ thread: { id: 'tri-s' }, threadId: 'tri-s', runnerId: 'sandbox' });
        }
        sandboxCalls.push({ userId, body });
        return ok({ thread: { id: 's-1' }, threadId: 's-1', runnerId: 'sandbox' });
      },
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
    expect(triageCalls).toHaveLength(1);
    expect(triageCalls[0]).toMatchObject({ permissionMode: 'plan', source: 'factory' });
    expect(sandboxCalls).toHaveLength(1);
    expect(sandboxCalls[0]!.userId).toBe('alice');
    expect(sandboxCalls[0]!.body).toMatchObject({ projectId: 'p1', source: 'factory' });
    // The sandbox launcher takes no thread mode: the sandbox is the isolation.
    expect(sandboxCalls[0]!.body.mode).toBeUndefined();
    const run = await eventually(factoryId, (r) => r.threadIds.length > 0);
    expect(run).toMatchObject({ state: 'working', threadIds: ['s-1'] });
  });

  test('a sandbox launch refusal starts nothing and the issue waits for a later tick', async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime: async () => 'sandbox' as const,
      waitThread: pendingThreads,
      launchSandbox: async () =>
        err({ kind: 'runner-error' as const, status: 409, message: 'no sandbox configured' }),
    });

    await poll.ticks[0]!();

    expect((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap()).toEqual([]);
  });

  test('a sandbox factory is blocked, admitting nothing, while sandboxes cannot install the runner', async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    let unavailable: string | null =
      "Sandboxes install the runner from the server's commit, and the local commit a10735ff0 is not pushed";
    const sandboxCalls: string[] = [];
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime: async () => 'sandbox' as const,
      waitThread: pendingThreads,
      sandboxUnavailable: async () => unavailable,
      launchSandbox: async (_userId, body) => {
        sandboxCalls.push(String(body.title));
        const id = roleOfThreadTitle(String(body.title)) === 'triage' ? 'tri-s' : 's-1';
        return ok({ thread: { id }, threadId: id, runnerId: 'sandbox' });
      },
    });
    const blockedReason = async () =>
      (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()?.blockedReason;

    await poll.ticks[0]!();

    expect(sandboxCalls).toEqual([]);
    expect((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap()).toEqual([]);
    expect(await blockedReason()).toContain('a10735ff0 is not pushed');

    // Once the commit is pushed, the next tick clears the block and admits the issue.
    unavailable = null;
    await poll.ticks[0]!();

    expect(await blockedReason()).toBeNull();
    const run = await eventually(factoryId, (r) => r.threadIds.length > 0);
    expect(run.threadIds).toEqual(['s-1']);
  });

  test('does not re-admit an issue that already has an active run', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 'old', projectId: 'p1', userId: 'alice', status: 'running' });
    const runs = createFactoryRunsRepository();
    const first = await runs.start({
      factoryId,
      issueNumber: 7,
      threadIds: ['old'],
      currentStep: 'implement',
    });
    await runs.updateInFlight(first._unsafeUnwrap().id, { state: 'working' });

    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
  });

  // A person (or the factory, putting a run on hold) marked the issue blocked.
  // A run merged its pull request, and the next tick still lists the issue
  // labelled and open (GitHub closes it a moment later): the label queued a
  // second run that was then stopped, and the board showed the issue as done
  // with no work on it.
  test('does not re-queue an issue whose run already merged', async () => {
    const factoryId = await enableFactory();
    const runs = createFactoryRunsRepository();
    const first = (
      await runs.start({ factoryId, issueNumber: 7, threadIds: [], currentStep: 'merge' })
    )._unsafeUnwrap();
    await runs.updateInFlight(first.id, { state: 'merged' });

    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
    const listed = (await runs.list(factoryId))._unsafeUnwrap();
    expect(listed.map((run) => run.state)).toEqual(['merged']);
  });

  // openspec factory-outcomes-over-time, 6.3: a scorer lives in its own
  // directory (`.funny/scorers/<slug>/scorer.md`); listing that folder's files
  // found none, so no live run was ever scored.
  test('a merged run is scored by a scorer in its own directory, with no member asking', async () => {
    const factoryId = await enableFactory();
    const runs = createFactoryRunsRepository();
    const first = (
      await runs.start({ factoryId, issueNumber: 7, threadIds: [], currentStep: 'merge' })
    )._unsafeUnwrap();
    await runs.updateInFlight(first.id, { state: 'merged' });

    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [], {
        files: {
          '.funny/scorers/quality/scorer.md': [
            '---',
            'name: quality',
            'target: run',
            'labels:',
            '  - value: good',
            '    score: 1',
            '  - value: poor',
            '    score: 0',
            'passing_score: 1',
            'sampling_rate: 100',
            '---',
            '',
            'Grade the change.',
          ].join('\n'),
        },
      }),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    const { createFactoryScoresRepository } =
      await import('../../../services/factory/scorers/index.js');
    const scores = (await createFactoryScoresRepository().listForRuns([first.id]))._unsafeUnwrap();
    expect(scores.get(first.id)).toEqual([
      expect.objectContaining({ scorerName: 'quality', gradedState: 'merged', state: 'claimed' }),
    ]);
    expect(launcher.calls).toHaveLength(1);
  });

  // A person stopped #592's run and the stop took its label off, but the next
  // tick's listing was read before that and still showed it labelled: a second
  // run started six seconds after the stop, which nobody had asked for.
  test('does not re-queue an issue a person stopped until the issue changes again', async () => {
    const factoryId = await enableFactory();
    const runs = createFactoryRunsRepository();
    const first = (
      await runs.start({ factoryId, issueNumber: 7, threadIds: [], currentStep: 'specify' })
    )._unsafeUnwrap();
    await runs.updateInFlight(first.id, { state: 'stopped' });
    const stoppedAt = (await runs.get(first.id))._unsafeUnwrap()!.completedAt!;
    const before = new Date(Date.parse(stoppedAt) - 60_000).toISOString();
    const issues: FactoryIssue[] = [{ number: 7, title: 'Fix it', url: 'u/7', updatedAt: before }];

    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', issues),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();
    expect(launcher.calls).toHaveLength(0);
    expect((await runs.list(factoryId))._unsafeUnwrap().map((run) => run.state)).toEqual([
      'stopped',
    ]);

    // The person puts the label back: GitHub changed the issue after the stop.
    issues[0] = {
      ...issues[0]!,
      updatedAt: new Date(Date.parse(stoppedAt) + 60_000).toISOString(),
    };
    await poll.ticks[0]!();
    expect(launcher.calls).toHaveLength(1);
  });

  // openspec factory-lanes, D2: the base is decided once, when the run is admitted.
  test('a run keeps the base branch it was admitted with when the setting changes', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 2 });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const mergeInto = { branch: 'develop' };
    const issues = [{ number: 1, title: 'a', url: 'u/1' }];
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', issues, { mergeInto }),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();
    expect(launcher.calls[0]!.body).toMatchObject({ baseBranch: 'develop', baseFromRemote: true });

    // The enabler now merges into `main`: the run in flight stays on `develop`,
    // and the next issue admitted takes `main`.
    mergeInto.branch = 'main';
    issues.push({ number: 2, title: 'b', url: 'u/2' });
    await poll.ticks[0]!();

    expect(launcher.calls[1]!.body).toMatchObject({ baseBranch: 'main' });
    const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    const baseOf = (issue: number) => runs.find((run) => run.issueNumber === issue)?.baseBranch;
    expect(baseOf(1)).toBe('develop');
    expect(baseOf(2)).toBe('main');
  });

  describe('lanes (openspec factory-lanes)', () => {
    const three = [
      { number: 1, title: 'a', url: 'u/1' },
      { number: 2, title: 'b', url: 'u/2' },
      { number: 3, title: 'c', url: 'u/3' },
    ];

    async function tickWith(
      script: GithubScript,
      issues = three,
      factory: Parameters<typeof enableFactory>[0] = {},
      /** Runs sent before the tick (a send with its own route). */
      sendFirst?: (factoryId: string) => unknown,
    ) {
      const factoryId = await enableFactory({ maxConcurrent: 5, ...factory });
      await sendFirst?.(factoryId);
      const poll = fakePoll();
      const launcher = fakeLauncher();
      const github = fakeGithub('acme/repo', issues, { mergeInto: { branch: 'dev' }, ...script });
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });
      await poll.ticks[0]!();
      const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      const runOf = (issue: number) => runs.find((run) => run.issueNumber === issue)!;
      return { factoryId, poll, launcher, github, runOf };
    }

    test('the first issue of a feature makes the lane and its branch; the next one reuses them', async () => {
      const { factoryId, launcher, github, runOf } = await tickWith({
        labels: { 1: ['feature:payments'], 2: ['Feature:Payments'], 3: [] },
      });

      expect(runOf(1)).toMatchObject({ baseBranch: 'feature/payments', lane: 'payments' });
      expect(runOf(2)).toMatchObject({ baseBranch: 'feature/payments', lane: 'payments' });
      // No lane label: the factory's own branch.
      expect(runOf(3)).toMatchObject({ baseBranch: 'dev', lane: null });
      // The branch is asked for once, when the lane is made.
      expect(github.ensuredBranches).toEqual(['feature/payments']);
      const bases = launcher.calls.map((call) => String(call.body.baseBranch)).sort();
      expect(bases).toEqual(['dev', 'feature/payments', 'feature/payments']);

      const { createFactoryLanesRepository } =
        await import('../../../services/factory/lanes/factory-lanes.js');
      const lanes = (await createFactoryLanesRepository().list(factoryId))._unsafeUnwrap();
      expect(lanes).toMatchObject([
        { name: 'payments', branch: 'feature/payments', state: 'active', syncState: 'idle' },
      ]);
    });

    test('a send that names its own branch runs its issue there, and leaves the others alone (D13)', async () => {
      const { runOf } = await tickWith({ labels: {} }, three, {}, (factoryId) =>
        createFactoryRunsRepository().enqueue({
          factoryId,
          issueNumbers: [3],
          flowName: 'issue-to-merge',
          route: { baseBranch: 'release' },
        }),
      );

      expect(runOf(3)).toMatchObject({ baseBranch: 'release', lane: null });
      expect(runOf(1)).toMatchObject({ baseBranch: 'dev', lane: null });
    });

    test('the send that makes a lane gives it the branch it starts from and finishes into (D13)', async () => {
      const { factoryId, github, runOf } = await tickWith(
        { labels: { 1: ['feature:payments'], 2: ['feature:search'] } },
        three,
        {},
        (id) =>
          createFactoryRunsRepository().enqueue({
            factoryId: id,
            issueNumbers: [1],
            flowName: 'issue-to-merge',
            route: { lane: { name: 'payments', baseBranch: 'release', finishBranch: 'qa' } },
          }),
      );

      // The run still works on the lane's branch; the lane was cut from `release`.
      expect(runOf(1)).toMatchObject({ baseBranch: 'feature/payments', lane: 'payments' });
      const cutFrom = Object.fromEntries(
        github.ensuredBranches.map((branch, index) => [branch, github.ensuredFrom[index]]),
      );
      expect(cutFrom).toEqual({ 'feature/payments': 'release', 'feature/search': null });

      const { createFactoryLanesRepository } =
        await import('../../../services/factory/lanes/factory-lanes.js');
      const lanes = (await createFactoryLanesRepository().list(factoryId))._unsafeUnwrap();
      expect(
        lanes.map(({ name, baseBranch, finishBranch }) => ({ name, baseBranch, finishBranch })),
      ).toEqual(
        expect.arrayContaining([
          { name: 'payments', baseBranch: 'release', finishBranch: 'qa' },
          // A lane made by a label alone follows the factory's settings.
          { name: 'search', baseBranch: null, finishBranch: null },
        ]),
      );
    });

    test('an issue with the labels of two lanes is not admitted, and says which', async () => {
      const { launcher, runOf } = await tickWith({ labels: { 1: ['feature:a', 'feature:b'] } }, [
        three[0]!,
      ]);
      expect(launcher.calls).toHaveLength(0);
      expect(runOf(1)).toMatchObject({
        state: 'requested',
        waitReason: { kind: 'lane-ambiguous', detail: 'a, b' },
      });
    });

    test('a lane label that names no branch keeps the issue queued, and makes no lane', async () => {
      const { factoryId, launcher, github, runOf } = await tickWith(
        { labels: { 1: ['feature:a..b'] } },
        [three[0]!],
      );
      expect(launcher.calls).toHaveLength(0);
      expect(runOf(1).waitReason?.kind).toBe('lane-invalid');
      expect(github.ensuredBranches).toEqual([]);
      const { createFactoryLanesRepository } =
        await import('../../../services/factory/lanes/factory-lanes.js');
      expect((await createFactoryLanesRepository().list(factoryId))._unsafeUnwrap()).toEqual([]);
    });

    test('a lane whose branch cannot be made keeps the issue queued with the reason', async () => {
      const { factoryId, launcher, runOf } = await tickWith(
        { labels: { 1: ['feature:a'] }, branchesRefused: true },
        [three[0]!],
      );
      expect(launcher.calls).toHaveLength(0);
      expect(runOf(1).waitReason).toMatchObject({ kind: 'lane-invalid' });
      expect(runOf(1).waitReason?.detail).toContain('feature/a');
      const { createFactoryLanesRepository } =
        await import('../../../services/factory/lanes/factory-lanes.js');
      expect((await createFactoryLanesRepository().list(factoryId))._unsafeUnwrap()).toEqual([]);
    });

    // D11: a new factory's lanes are `lane:<name>`, so a team's `feature:` label makes none.
    test('with the default prefixes, `lane:` makes a lane and a `feature:` label does not', async () => {
      const { github, runOf } = await tickWith(
        { labels: { 1: ['lane:auth'], 2: ['feature:billing'] } },
        three.slice(0, 2),
        { laneLabelPrefix: undefined, laneBranchPrefix: undefined },
      );
      expect(runOf(1)).toMatchObject({ baseBranch: 'lane/auth', lane: 'auth' });
      expect(runOf(2)).toMatchObject({ baseBranch: 'dev', lane: null });
      expect(github.ensuredBranches).toEqual(['lane/auth']);
    });

    // D12: two members' factories must not share a lane branch.
    test("a lane whose branch is another member's lane keeps the issue queued, and makes no lane", async () => {
      seedProjectMember(testDb.db, { projectId: 'p1', userId: 'bob', role: 'member' });
      const settings = createFactorySettingsService();
      (
        await settings.save('bob', 'p1', {
          enabled: false,
          laneLabelPrefix: 'feature:',
          laneBranchPrefix: 'feature/',
        })
      )._unsafeUnwrap();
      const bobs = (await settings.factoryId('bob', 'p1'))._unsafeUnwrap()!;
      (
        await createFactoryLanesRepository().ensure(bobs, { name: 'auth', branch: 'feature/auth' })
      )._unsafeUnwrap();

      const { factoryId, launcher, github, runOf } = await tickWith(
        { labels: { 1: ['feature:auth'], 2: ['feature:search'] } },
        three.slice(0, 2),
      );
      expect(runOf(1)).toMatchObject({ state: 'requested', waitReason: { kind: 'lane-invalid' } });
      expect(runOf(1).waitReason?.detail).toContain('feature/auth');
      // A branch no other factory runs a lane on is still made (or adopted).
      expect(runOf(2)).toMatchObject({ baseBranch: 'feature/search', lane: 'search' });
      expect(github.ensuredBranches).toEqual(['feature/search']);
      expect(launcher.calls).toHaveLength(1);
      const own = (await createFactoryLanesRepository().list(factoryId))._unsafeUnwrap();
      expect(own.map((lane) => lane.name)).toEqual(['search']);
    });

    test('a label changed after admission does not move the run', async () => {
      const labels: Record<number, string[]> = { 1: ['feature:a'] };
      const { factoryId, poll } = await tickWith({ labels }, [three[0]!]);
      labels[1] = ['feature:b'];
      await poll.ticks[0]!();
      const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      expect(run).toMatchObject({ baseBranch: 'feature/a', lane: 'a' });
    });

    // D5: a blocker's work on another branch counts only once it is in this run's base.
    describe('a blocker on another branch', () => {
      async function withMergedBlocker(blocker: { baseBranch: string; lane: string | null }) {
        const factoryId = await enableFactory({ maxConcurrent: 5, dependencies: 'stack' });
        const blockerRun = (
          await createFactoryRunsRepository().start({
            factoryId,
            issueNumber: 40,
            state: 'merged',
            ...blocker,
          })
        )._unsafeUnwrap();
        await createFactoryRunsRepository().update(blockerRun.id, {
          prUrl: 'https://github.com/acme/repo/pull/400',
        });
        const contains: Record<string, string[]> = { 'sha-40': [blocker.baseBranch] };
        const poll = fakePoll();
        const launcher = fakeLauncher();
        const github = fakeGithub('acme/repo', [{ number: 31, title: 'x', url: 'u/31' }], {
          mergeInto: { branch: 'dev' },
          labels: { 31: ['feature:a'] },
          blockers: { 31: [{ number: 40, repo: 'acme/repo', open: false }] },
          mergeCommits: { 400: 'sha-40' },
          contains,
        });
        await startWatcherWithProof({
          ports,
          github,
          createPoll: poll.createPoll,
          launch: launcher.launch,
          resolveRuntime,
          waitThread: pendingThreads,
        });
        const run31 = async () =>
          (await createFactoryRunsRepository().list(factoryId))
            ._unsafeUnwrap()
            .find((run) => run.issueNumber === 31)!;
        return { poll, launcher, github, contains, run31 };
      }

      test('merged into another lane: the issue waits until its own branch has that merge', async () => {
        const { poll, launcher, github, contains, run31 } = await withMergedBlocker({
          baseBranch: 'feature/b',
          lane: 'b',
        });

        await poll.ticks[0]!();
        expect(launcher.calls).toHaveLength(0);
        expect((await run31()).waitReason).toEqual({
          kind: 'blocker-on-other-branch',
          blockers: [40],
        });

        // The other lane was finished into dev, and dev synced into feature/a.
        contains['sha-40'] = ['feature/b', 'dev', 'feature/a'];
        await poll.ticks[0]!();
        expect(launcher.calls).toHaveLength(1);
        expect(await run31()).toMatchObject({ baseBranch: 'feature/a', waitReason: null });
        // The merge commit was read from the pull request once, then kept on the run.
        expect(github.mergeCommitReads).toBe(1);
      });
    });

    // D4: the tick keeps each lane in sync with the branch the factory merges into.
    describe('sync', () => {
      async function factoryWithLane(script: GithubScript, merged = false) {
        const factoryId = await enableFactory();
        testDb.sqlite.run(
          `INSERT INTO factory_lanes (id, factory_id, name, branch, created_at)
           VALUES ('l1', '${factoryId}', 'a', 'feature/a', '2026-01-01')`,
        );
        if (merged) {
          const runs = createFactoryRunsRepository();
          const run = (await runs.start({ factoryId, issueNumber: 1 }))._unsafeUnwrap();
          await runs.updateInFlight(run.id, {
            state: 'merged',
            prUrl: 'https://github.com/acme/repo/pull/9',
          });
        }
        const poll = fakePoll();
        const github = fakeGithub('acme/repo', [], {
          mergeInto: { branch: 'dev' },
          laneSync: { heads: { dev: 'dev-2', 'feature/a': 'a-1' } },
          ...script,
        });
        await startWatcherWithProof({
          ports,
          github,
          createPoll: poll.createPoll,
          launch: fakeLauncher().launch,
          resolveRuntime,
          waitThread: pendingThreads,
        });
        const syncState = () =>
          present(
            testDb.sqlite
              .query<{ sync_state: string; last_synced_base_sha: string | null }, []>(
                'SELECT sync_state, last_synced_base_sha FROM factory_lanes',
              )
              .get(),
            'the lane',
          );
        return { poll, github, syncState };
      }

      test('a tick brings the base into a lane that lacks it, and the next one merges it', async () => {
        const { poll, github, syncState } = await factoryWithLane({});
        await poll.ticks[0]!();
        expect(github.syncCalls).toEqual([
          'reset factory/sync/a a-1',
          'merge dev-2 into factory/sync/a',
          'pr factory/sync/a -> feature/a',
        ]);
        expect(syncState().sync_state).toBe('checking');

        await poll.ticks[0]!();
        expect(github.merges).toBe(1);
        expect(syncState()).toEqual({ sync_state: 'idle', last_synced_base_sha: 'dev-2' });
      });

      test('a lane with its own base syncs with that branch, not with "merge into" (D13)', async () => {
        const { poll, github } = await factoryWithLane({
          laneSync: { heads: { dev: 'dev-2', release: 'rel-5', 'feature/a': 'a-1' } },
        });
        testDb.sqlite.run(`UPDATE factory_lanes SET base_branch = 'release'`);
        await poll.ticks[0]!();
        expect(github.syncCalls).toContain('merge rel-5 into factory/sync/a');
        expect(github.syncCalls).not.toContain('merge dev-2 into factory/sync/a');
      });

      test("a conflicting sync starts an agent on the enabler's runtime, on the scratch branch", async () => {
        const launcher = fakeLauncher();
        const factoryId = await enableFactory();
        testDb.sqlite.run(
          `INSERT INTO factory_lanes (id, factory_id, name, branch, created_at)
           VALUES ('l1', '${factoryId}', 'a', 'feature/a', '2026-01-01')`,
        );
        const poll = fakePoll();
        await startWatcherWithProof({
          ports,
          github: fakeGithub('acme/repo', [], {
            mergeInto: { branch: 'dev' },
            laneSync: { heads: { dev: 'dev-2', 'feature/a': 'a-1' }, conflict: true },
          }),
          createPoll: poll.createPoll,
          launch: launcher.launch,
          resolveRuntime,
          waitThread: pendingThreads,
        });
        await poll.ticks[0]!();

        expect(launcher.calls).toHaveLength(1);
        expect(launcher.calls[0]!.userId).toBe('alice');
        expect(launcher.calls[0]!.body).toMatchObject({
          projectId: 'p1',
          mode: 'worktree',
          source: 'factory',
          branch: 'factory/sync/a',
          requireBranch: true,
          baseBranch: 'feature/a',
          baseFromRemote: true,
        });
        expect(String(launcher.calls[0]!.body.prompt)).toContain('origin/dev');
        const row = present(
          testDb.sqlite
            .query<{ sync_state: string; sync_thread_id: string | null }, []>(
              'SELECT sync_state, sync_thread_id FROM factory_lanes',
            )
            .get(),
          'the lane',
        );
        expect(row).toEqual({ sync_state: 'resolving', sync_thread_id: 't-1' });
        // A sync takes no slot of the factory's issue stages: no run was made for it.
        expect((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap()).toEqual([]);
      });

      test('no sync starts while the base branch has an incident', async () => {
        const { poll, github, syncState } = await factoryWithLane(
          {
            baseCi: {
              kind: 'failing',
              checks: [{ name: 'test', conclusion: 'failure', excerpt: 'boom' }],
            },
          },
          true,
        );
        await poll.ticks[0]!();
        expect(github.syncCalls).toEqual([]);
        expect(syncState().sync_state).toBe('idle');
      });
    });

    // Task 12.2 of openspec factory-lanes: the whole lifecycle on the fake GitHub, tick by tick.
    test('end to end: two lanes, a commit on dev, a cross-lane blocker and a finished lane', async () => {
      const factoryId = await enableFactory({ maxConcurrent: 5, dependencies: 'stack' });
      const issues: FactoryIssue[] = [
        { number: 1, title: 'Pay by card', url: 'u/1' },
        { number: 2, title: 'Search box', url: 'u/2' },
        { number: 3, title: 'Fix a typo', url: 'u/3' },
      ];
      // What GitHub holds; the test moves it as people and the agent would.
      const heads: Record<string, string> = {
        dev: 'dev-1',
        'feature/a': 'a-1',
        'feature/b': 'b-1',
      };
      const contains: Record<string, string[]> = { 'dev-1': ['dev', 'feature/a', 'feature/b'] };
      const conflictOn = ['factory/sync/a'];
      const prStates: Record<number, 'open' | 'merged' | 'closed'> = {};
      const mergeCommits: Record<number, string> = {};
      const github = fakeGithub('acme/repo', issues, {
        mergeInto: { branch: 'dev' },
        labels: { 1: ['feature:a'], 2: ['feature:b'], 3: [], 31: ['feature:a'] },
        blockers: { 31: [{ number: 2, repo: 'acme/repo', open: false }] },
        laneSync: {
          heads,
          conflictOn,
          prNumbers: { 'factory/sync/a': 81, 'factory/sync/b': 82 },
        },
        contains,
        prStates,
        mergeCommits,
      });
      // Every agent's turn has ended by the next tick.
      const launches: StartThreadInput[] = [];
      const launch = async (input: StartThreadInput): Promise<LaunchResult> => {
        if (isReviewerLaunch(input)) return launchReviewer(input);
        launches.push(input);
        const id = `e2e-${launches.length}`;
        seedThread(testDb.db, {
          id,
          projectId: 'p1',
          userId: 'alice',
          title: String(input.body.title),
          status: 'completed',
          source: 'factory',
        });
        return launchedThread(id);
      };
      const poll = fakePoll();
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch,
        resolveRuntime,
      });
      const tick = () => poll.ticks[0]!();
      const runs = async () =>
        (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      const runOf = async (issue: number) => (await runs()).find((r) => r.issueNumber === issue);
      const lanes = async () =>
        (await createFactoryLanesRepository().list(factoryId))._unsafeUnwrap();
      const laneOf = async (name: string) =>
        present(
          (await lanes()).find((l) => l.name === name),
          name,
        );
      // Flows go on after the tick that started them.
      const until = async (what: string, done: () => Promise<boolean>) => {
        for (let i = 0; i < 400; i++) {
          if (await done()) return;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        throw new Error(`never reached: ${what}`);
      };

      // 1. Admission: a lane per feature label, made with its branch; the unlaned issue on dev.
      await tick();
      expect(await runOf(1)).toMatchObject({ lane: 'a', baseBranch: 'feature/a' });
      expect(await runOf(2)).toMatchObject({ lane: 'b', baseBranch: 'feature/b' });
      expect(await runOf(3)).toMatchObject({ lane: null, baseBranch: 'dev' });
      expect([...github.ensuredBranches].sort()).toEqual(['feature/a', 'feature/b']);
      await until(
        'the three runs merged',
        async () => (await runs()).filter((r) => r.state === 'merged').length === 3,
      );
      // The factory closes a lane's issue itself; GitHub closes the one merged into dev.
      await until('the lane issues closed', async () => github.closedIssues.length === 2);
      expect([...github.closedIssues].sort()).toEqual([1, 2]);

      // 2. A commit on dev: both lanes sync. b merges cleanly; a conflicts and goes to an agent.
      heads.dev = 'dev-2';
      await tick();
      expect((await laneOf('b')).syncState).toBe('checking');
      expect((await laneOf('a')).syncState).toBe('resolving');
      const syncAgent = launches.find((l) => l.body.branch === 'factory/sync/a');
      expect(syncAgent?.body).toMatchObject({ baseBranch: 'feature/a', requireBranch: true });
      expect(launches.some((l) => l.body.branch === 'factory/sync/b')).toBe(false);

      // The agent pushed the merge to the scratch branch.
      contains['dev-2'] = ['dev', 'factory/sync/a'];
      await tick();
      await tick();
      expect(await laneOf('a')).toMatchObject({ syncState: 'idle', lastSyncedBaseSha: 'dev-2' });
      expect(await laneOf('b')).toMatchObject({ syncState: 'idle', lastSyncedBaseSha: 'dev-2' });
      expect(github.syncCalls).toContain('pr factory/sync/a -> feature/a');
      expect(github.syncCalls).toContain('pr factory/sync/b -> feature/b');
      contains['dev-2'].push('feature/a', 'feature/b');

      // 3. #31 in lane a is blocked by #2, merged into lane b: it waits for that work.
      mergeCommits[present(prNumberOf((await runOf(2))?.prUrl ?? ''), '#2 PR')] = 'sha-2';
      contains['sha-2'] = ['feature/b'];
      issues.push({ number: 31, title: 'Pay from search results', url: 'u/31' });
      await tick();
      expect(await runOf(31)).toMatchObject({
        state: 'requested',
        waitReason: { kind: 'blocker-on-other-branch', blockers: [2] },
      });

      // Lane b is finished: its pull request into dev merged.
      await createFactoryLanesRepository().setFinishPullRequest((await laneOf('b')).id, 90);
      prStates[90] = 'merged';
      heads.dev = 'dev-3';
      contains['sha-2'] = ['feature/b', 'dev'];
      conflictOn.length = 0;
      // An hour later: lane a may sync again.
      testDb.sqlite.run(`UPDATE factory_lanes SET sync_started_at = '2026-01-01T00:00:00.000Z'`);
      await tick();
      expect((await laneOf('b')).state).toBe('finished');
      // In dev, not yet in feature/a: still waiting.
      expect((await runOf(31))?.state).toBe('requested');
      await tick();
      expect(await laneOf('a')).toMatchObject({ syncState: 'idle', lastSyncedBaseSha: 'dev-3' });
      // A finished lane is not synced any more.
      expect((await laneOf('b')).lastSyncedBaseSha).toBe('dev-2');

      // The sync brought #2's work into feature/a: #31 is admitted on its lane.
      contains['sha-2'].push('feature/a');
      await tick();
      expect(await runOf(31)).toMatchObject({
        lane: 'a',
        baseBranch: 'feature/a',
        waitReason: null,
      });
      await until('#31 merged', async () => (await runOf(31))?.state === 'merged');
      await until('#31 closed', async () => github.closedIssues.includes(31));

      // 4. The finished lane is removed; its branch is left on GitHub.
      const removed = await createFactorySettingsService().removeLane('alice', 'p1', 'b');
      expect(removed.isOk()).toBe(true);
      expect((await lanes()).map((l) => l.name)).toEqual(['a']);
    });

    test("a finished lane's label sends the issue to the factory's own branch", async () => {
      const factoryId = await enableFactory({ maxConcurrent: 5 });
      testDb.sqlite.run(
        `INSERT INTO factory_lanes (id, factory_id, name, branch, state, created_at)
         VALUES ('l1', '${factoryId}', 'a', 'feature/a', 'finished', '2026-01-01')`,
      );
      const poll = fakePoll();
      const github = fakeGithub('acme/repo', [three[0]!], {
        mergeInto: { branch: 'dev' },
        labels: { 1: ['feature:a'] },
      });
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: fakeLauncher().launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });
      await poll.ticks[0]!();
      const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      expect(run).toMatchObject({ baseBranch: 'dev', lane: null });
      expect(github.ensuredBranches).toEqual([]);
    });

    test('creating a lane stores a CI warning when workflow branch filters exclude its branch (4.5)', async () => {
      const factoryId = await enableFactory({ maxConcurrent: 5 });
      const poll = fakePoll();
      const github = fakeGithub('acme/repo', [three[0]!], {
        mergeInto: { branch: 'dev' },
        labels: { 1: ['feature:payments'] },
        files: {
          '.github/workflows/ci.yml':
            'on:\n  pull_request:\n    branches: [main, dev]\n  push:\n    branches: [main, dev]\n',
        },
      });
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: fakeLauncher().launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });
      await poll.ticks[0]!();

      const lane = (
        await createFactoryLanesRepository().find(factoryId, 'payments')
      )._unsafeUnwrap();
      expect(lane?.ciWarning).toContain('feature/payments');
    });

    test('creating a lane stores no CI warning when a workflow filter includes its branch (4.5)', async () => {
      const factoryId = await enableFactory({ maxConcurrent: 5 });
      const poll = fakePoll();
      const github = fakeGithub('acme/repo', [three[0]!], {
        mergeInto: { branch: 'dev' },
        labels: { 1: ['feature:payments'] },
        files: {
          '.github/workflows/ci.yml':
            "on:\n  pull_request:\n    branches: [main, dev, 'feature/**']\n",
        },
      });
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: fakeLauncher().launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });
      await poll.ticks[0]!();

      const lane = (
        await createFactoryLanesRepository().find(factoryId, 'payments')
      )._unsafeUnwrap();
      expect(lane?.ciWarning).toBeNull();
    });
  });

  test('a run sent back to the queue and admitted again keeps its first base branch', async () => {
    const factoryId = await enableFactory();
    const runs = createFactoryRunsRepository();
    const queued = (
      await runs.enqueue({ factoryId, issueNumbers: [5], flowName: 'issue-to-merge' })
    )._unsafeUnwrap().queued[0]!;
    expect((await runs.admit(factoryId, queued.id, { branch: 'develop' }))._unsafeUnwrap()).toBe(
      'admitted',
    );
    expect((await runs.requeue(queued.id))._unsafeUnwrap()).toBe(true);
    expect((await runs.admit(factoryId, queued.id, { branch: 'main' }))._unsafeUnwrap()).toBe(
      'admitted',
    );

    const [stored] = (await runs.list(factoryId))._unsafeUnwrap();
    expect(stored!.baseBranch).toBe('develop');
  });

  test('admits at most maxConcurrent issues per tick', async () => {
    await enableFactory({ maxConcurrent: 1 });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [
        { number: 1, title: 'a', url: 'u/1' },
        { number: 2, title: 'b', url: 'u/2' },
      ]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(1);
    expect(launcher.calls[0]!.body.title).toContain('#1');
  });

  test('a tick still running is not overlapped by the next one', async () => {
    await enableFactory();
    const poll = fakePoll();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls: StartThreadInput[] = [];
    const slowLaunch = async (input: StartThreadInput): Promise<LaunchResult> => {
      // The triage agent starts at once; the implementing agent's launch is the slow one.
      if (isReviewerLaunch(input)) return launchReviewer(input);
      calls.push(input);
      await gate;
      return launchedThread('t-1');
    };
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: slowLaunch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    const first = poll.ticks[0]!();
    await poll.ticks[0]!(); // fires while the first launch is still in flight
    release();
    await first;

    expect(calls).toHaveLength(1);
  });

  test('the issue is taken before the launch returns, so no second run starts for it', async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    let seenDuringLaunch: unknown = 'unset';
    const launch = async (input: StartThreadInput): Promise<LaunchResult> => {
      // The run's first launch (its triage agent): the issue is already taken.
      if (seenDuringLaunch === 'unset') {
        seenDuringLaunch = (
          await createFactoryRunsRepository().activeByIssue(factoryId, 7)
        )._unsafeUnwrap()?.state;
      }
      return isReviewerLaunch(input) ? launchReviewer(input) : launchedThread('t-1');
    };
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(seenDuringLaunch).toBe('queued');
  });

  test('a launch that fails leaves no run, and a later tick tries again', async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const offline = fakeLauncher('offline');
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: offline.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();
    await poll.ticks[0]!();

    // Each tick tried the implementing agent once (and its triage before it).
    expect(offline.calls.filter(isImplementerLaunch)).toHaveLength(2);
    expect((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap()).toEqual([]);
  });

  test(`an issue that failed ${MAX_ATTEMPTS} times is not admitted again`, async () => {
    const factoryId = await enableFactory();
    const runs = createFactoryRunsRepository();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const run = (await runs.start({ factoryId, issueNumber: 7 }))._unsafeUnwrap();
      await runs.updateInFlight(run.id, { state: 'failed' });
    }
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
  });

  test('free slots fill together: each launch does not wait for the one before', async () => {
    await enableFactory({ maxConcurrent: 3 });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    // Each first launch answers only once all three flows asked for one: one at a
    // time, the first would hold the tick for ADMIT_WAIT_MS (past the test's timeout).
    let asked = 0;
    let allAsked: () => void = () => {};
    const together = new Promise<void>((resolve) => (allAsked = resolve));
    const launch = async (input: StartThreadInput) => {
      if (++asked === 3) allAsked();
      await together;
      return launcher.launch(input);
    };
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [
        { number: 1, title: 'a', url: 'u/1' },
        { number: 2, title: 'b', url: 'u/2' },
        { number: 3, title: 'c', url: 'u/3' },
      ]),
      createPoll: poll.createPoll,
      launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(asked).toBeGreaterThanOrEqual(3);
  });

  test('a run waiting for a person frees its slot but still holds its issue', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 1 });
    const runs = createFactoryRunsRepository();
    const parked = (await runs.start({ factoryId, issueNumber: 1 }))._unsafeUnwrap();
    await runs.updateInFlight(parked.id, { state: 'waiting_human' });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [
        { number: 1, title: 'a', url: 'u/1' },
        { number: 2, title: 'b', url: 'u/2' },
      ]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls.map((call) => call.body.title)).toEqual(['[Factory] #2 b']);
  });

  // Change factory-agent-roles, phase 2: triage, through the real watcher.
  describe('triage', () => {
    const json = (value: unknown) => ['```json', JSON.stringify(value), '```'].join('\n');
    const asks = json({ decision: 'needs_info', questions: ['Which endpoint is slow?'] });
    const readyFor = (paths: string[]) =>
      json({
        decision: 'ready',
        contract: { acceptanceCriteria: ['It works'], likelyPaths: paths },
      });
    const issues = [
      { number: 1, title: 'a', url: 'u/1' },
      { number: 2, title: 'b', url: 'u/2' },
    ];
    const implementing = (launcher: ReturnType<typeof fakeLauncher>) =>
      launcher.calls.filter(isImplementerLaunch).map((call) => call.body.title);
    const runOf = async (factoryId: string, issue: number) =>
      (await createFactoryRunsRepository().list(factoryId))
        ._unsafeUnwrap()
        .find((run) => run.issueNumber === issue)!;

    /** A watcher whose triage agent says `says(threadId)`; the work after it never finishes. */
    async function watching(
      script: GithubScript,
      says: (threadId: string) => string,
      listed = issues.slice(0, 1),
    ) {
      const factoryId = await enableFactory({ maxConcurrent: 2 });
      const poll = fakePoll();
      const launcher = fakeLauncher();
      const github = fakeGithub('acme/repo', listed, script);
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: pendingThreads,
        lastThreadMessage: async (threadId) =>
          threadId.startsWith('tri-') ? says(threadId) : null,
      });
      return { factoryId, poll, launcher, github };
    }

    test('an ambiguous issue gets one comment, holds no slot and starts no implementing agent', async () => {
      const { factoryId, poll, launcher, github } = await watching({}, () => asks);
      await poll.ticks[0]!();

      const run = await runOf(factoryId, 1);
      expect(run.state).toBe('needs_info');
      expect(run.triage).toMatchObject({
        decision: 'needs_info',
        items: ['Which endpoint is slow?'],
      });
      expect(github.comments).toHaveLength(1);
      expect(github.comments[0]).toMatchObject({ issue: 1 });
      expect(implementing(launcher)).toEqual([]);
      expect((await createFactoryRunsRepository().countActive(factoryId))._unsafeUnwrap()).toBe(0);
    });

    test('a triage hold whose write was refused ends the run by its stored state', async () => {
      const factoryId = await enableFactory({ maxConcurrent: 2 });
      const poll = fakePoll();
      const runs = createFactoryRunsRepository();
      await startWatcherWithProof({
        ports,
        github: fakeGithub('acme/repo', issues.slice(0, 1)),
        createPoll: poll.createPoll,
        launch: fakeLauncher().launch,
        resolveRuntime,
        waitThread: pendingThreads,
        lastThreadMessage: async (threadId) => {
          if (!threadId.startsWith('tri-')) return null;
          // Another writer moves the run on before triage asks on its issue:
          // the `needs_info` write is refused (`triaging` only).
          const run = await runOf(factoryId, 1);
          (
            await runs.update(run.id, {
              threadIds: ['impl-elsewhere'],
              prUrl: 'https://github.com/acme/repo/pull/7',
            })
          )._unsafeUnwrap();
          expect((await runs.updateInFlight(run.id, { state: 'pr_open' }))._unsafeUnwrap()).toBe(
            true,
          );
          return asks;
        },
      });
      await poll.ticks[0]!();

      // Not left in flight: parked for the member at the failed step, as stored.
      const run = await eventually(factoryId, (r) => r.state !== 'pr_open');
      expect(run.state).toBe('waiting_human');
      expect(run.currentStep).toBe('triage');
    });

    test('the label does not start a second run, and an unchanged issue is not triaged again', async () => {
      const { factoryId, poll, github } = await watching({}, () => asks);
      await poll.ticks[0]!();
      await poll.ticks[0]!();
      await poll.ticks[0]!();

      const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      expect(runs).toHaveLength(1);
      expect(runs[0]?.state).toBe('needs_info');
      // Still the one comment, and the one triage.
      expect(github.comments).toHaveLength(1);
    });

    test('the author answers: the issue is triaged again and, now clear, worked', async () => {
      const script: GithubScript = {};
      let answer = asks;
      const { factoryId, poll, launcher } = await watching(script, () => answer);
      await poll.ticks[0]!();
      expect((await runOf(factoryId, 1)).state).toBe('needs_info');

      // A comment on the issue moves its update time; triage now finds it clear.
      script.updated = { 1: '2030-01-01T00:00:00Z' };
      answer = readyFor([]);
      await poll.ticks[0]!();

      const run = await eventually(factoryId, (r) => r.threadIds.length > 0);
      expect(run.state).toBe('working');
      expect(run.triage).toMatchObject({ decision: 'ready' });
      expect(implementing(launcher)).toHaveLength(1);
      // A second triage on its own thread: the first one's answer is not read again.
      const triageThreads = testDb.sqlite
        .query("SELECT COUNT(*) AS n FROM threads WHERE title LIKE '[Factory triage]%'")
        .get() as { n: number };
      expect(triageThreads.n).toBe(2);
      // The same run, not a second one.
      expect((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap()).toHaveLength(1);
    });

    test('two issues that touch the same file run one after the other, the second without a new triage', async () => {
      const { factoryId, poll, launcher } = await watching(
        {},
        () => readyFor(['src/db/migrate.ts']),
        issues,
      );
      await poll.ticks[0]!();

      // The first works; the second waits in the queue, with its contract and the reason.
      expect(implementing(launcher)).toEqual(['[Factory] #1 a']);
      const waiting = await runOf(factoryId, 2);
      expect(waiting.state).toBe('requested');
      expect(waiting.waitReason).toEqual({ kind: 'paths-overlap', blockers: [1] });
      expect(waiting.triage).toMatchObject({ decision: 'ready' });
      const triages = () =>
        testDb.sqlite
          .query("SELECT COUNT(*) AS n FROM threads WHERE title LIKE '[Factory triage]%'")
          .get() as { n: number };
      expect(triages().n).toBe(2);

      // Still waiting while the first works.
      await poll.ticks[0]!();
      expect(implementing(launcher)).toEqual(['[Factory] #1 a']);

      // The first leaves those states: the second starts, with the contract it already has.
      const first = await runOf(factoryId, 1);
      await createFactoryRunsRepository().updateInFlight(first.id, { state: 'waiting_human' });
      await poll.ticks[0]!();
      // Admitted from the queue, the second run's thread is named from the issue as it is now.
      expect(implementing(launcher)).toEqual(['[Factory] #1 a', '[Factory] #2 b']);
      expect(triages().n).toBe(2);
    });

    // Two issues for one bug: the second used to be implemented again, from a
    // contract written before the first one merged.
    test('the first merges while the second waits: the second is triaged again, and closed as done', async () => {
      let answer = readyFor(['src/db/migrate.ts']);
      const { factoryId, poll, launcher, github } = await watching({}, () => answer, issues);
      await poll.ticks[0]!();
      expect((await runOf(factoryId, 2)).triage).toMatchObject({
        decision: 'ready',
        heldForPaths: true,
      });

      const first = await runOf(factoryId, 1);
      await createFactoryRunsRepository().updateInFlight(first.id, { state: 'merged' });
      answer = json({ decision: 'already_done', evidence: ['The fix of issue 1 covers it'] });
      await poll.ticks[0]!();

      for (let i = 0; i < 400 && github.closedIssues.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const second = await runOf(factoryId, 2);
      expect(second.state).toBe('done');
      expect(second.triage).toMatchObject({ decision: 'already_done' });
      expect(github.closedIssues).toEqual([2]);
      // No implementer for the duplicate, and a third triage thread (its second).
      expect(implementing(launcher)).toEqual(['[Factory] #1 a']);
      const triages = testDb.sqlite
        .query("SELECT COUNT(*) AS n FROM threads WHERE title LIKE '[Factory triage]%'")
        .get() as { n: number };
      expect(triages.n).toBe(3);
    });

    test('issues that touch different files work at once', async () => {
      const { poll, launcher } = await watching(
        {},
        (threadId) => readyFor([`src/${threadId}.ts`]),
        issues,
      );
      await poll.ticks[0]!();
      expect(implementing(launcher)).toEqual(['[Factory] #1 a', '[Factory] #2 b']);
    });
  });

  // Change factory-agent-roles, D10: a broken base branch pauses admissions.
  describe('an incident', () => {
    const red: CiState = {
      kind: 'failing',
      checks: [{ name: 'test', conclusion: 'failure', excerpt: 'expected 3, got 2' }],
    };

    /** A factory with a run merged just now, and one labelled issue waiting. */
    async function afterAMerge(script: GithubScript) {
      const factoryId = await enableFactory();
      const runs = createFactoryRunsRepository();
      const merged = (await runs.start({ factoryId, issueNumber: 1 }))._unsafeUnwrap();
      await runs.updateInFlight(merged.id, {
        state: 'merged',
        prUrl: 'https://github.com/acme/repo/pull/9',
      });
      const poll = fakePoll();
      const launcher = fakeLauncher();
      const notices: Array<{ userId: string; body: string }> = [];
      await startWatcherWithProof({
        ports,
        github: fakeGithub('acme/repo', [{ number: 2, title: 'b', url: 'u/2' }], script),
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: pendingThreads,
        notify: async (userId, notice) => notices.push({ userId, body: notice.body }),
      });
      const blockedReason = async () =>
        (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()?.blockedReason;
      const sentinels = () =>
        launcher.calls.filter((call) => roleOfThreadTitle(String(call.body.title)) === 'sentinel');
      return { factoryId, poll, launcher, blockedReason, sentinels };
    }

    test('the base branch red after a merge: no issue is admitted, and a sentinel starts', async () => {
      const { poll, launcher, blockedReason, sentinels } = await afterAMerge({ baseCi: red });
      await poll.ticks[0]!();

      expect(launcher.calls.filter(isImplementerLaunch)).toEqual([]);
      expect(sentinels()).toHaveLength(1);
      expect(sentinels()[0]!.body).toMatchObject({ permissionMode: 'plan' });
      expect(await blockedReason()).toContain('Incident: the base branch main of acme/repo is red');
      // Still paused on the next tick, with the one incident and the one sentinel.
      await poll.ticks[0]!();
      expect(launcher.calls.filter(isImplementerLaunch)).toEqual([]);
      expect(sentinels()).toHaveLength(1);
    });

    test('the base branch green again: the incident closes and the issue is admitted', async () => {
      const script: GithubScript = { baseCi: red };
      const { poll, launcher, blockedReason } = await afterAMerge(script);
      await poll.ticks[0]!();
      expect(launcher.calls.filter(isImplementerLaunch)).toEqual([]);

      script.baseCi = { kind: 'green' };
      await poll.ticks[0]!();
      expect(launcher.calls.filter(isImplementerLaunch).map((call) => call.body.title)).toEqual([
        '[Factory] #2 b',
      ]);
      expect(await blockedReason()).toBeNull();
    });

    test('a green base branch after a merge admits as usual', async () => {
      const { poll, launcher, sentinels } = await afterAMerge({});
      await poll.ticks[0]!();
      expect(launcher.calls.filter(isImplementerLaunch)).toHaveLength(1);
      expect(sentinels()).toEqual([]);
    });

    // openspec factory-flaky-base-recheck: a red base is checked again before anybody is told.
    describe('on a host that can run the failed checks again', () => {
      test('without an earlier pass, admissions wait for the re-run and then go on', async () => {
        const reruns: string[][] = [];
        const script: GithubScript = { baseCi: red, baseReruns: { asked: reruns, passed: false } };
        const { poll, launcher, blockedReason, sentinels } = await afterAMerge(script);
        await poll.ticks[0]!();
        await poll.ticks[0]!();
        expect(reruns).toEqual([['test']]);
        expect(launcher.calls).toEqual([]);
        expect(await blockedReason()).toContain('is being checked again (test)');

        script.baseCi = { kind: 'green' };
        await poll.ticks[0]!();
        expect(launcher.calls.filter(isImplementerLaunch)).toHaveLength(1);
        expect(sentinels()).toEqual([]);
        expect(await blockedReason()).toBeNull();
        // The flaky failure became an issue, and what the factory did is in the activities.
        const kinds = testDb.sqlite
          .query<{ kind: string }, []>('SELECT kind FROM activities')
          .all()
          .map(({ kind }) => kind);
        expect(kinds).toContain('factory.base_recheck');
        expect(kinds).toContain('factory.flaky_issue');
      });

      test('with an earlier pass on the commit, the factory keeps admitting', async () => {
        const reruns: string[][] = [];
        const { poll, launcher, blockedReason, sentinels } = await afterAMerge({
          baseCi: red,
          baseReruns: { asked: reruns, passed: true },
        });
        await poll.ticks[0]!();
        expect(reruns).toHaveLength(1);
        expect(launcher.calls.filter(isImplementerLaunch)).toHaveLength(1);
        expect(sentinels()).toEqual([]);
        expect(await blockedReason()).toBeNull();
      });
    });

    // openspec factory-lanes, D6: an incident on one lane holds only that lane.
    test('an incident on feature/a holds feature:a while admitting feature:b and unlaned issues', async () => {
      const factoryId = await enableFactory({ maxConcurrent: 4 });
      const runsRepo = createFactoryRunsRepository();
      const merged = (
        await runsRepo.start({
          factoryId,
          issueNumber: 1,
          baseBranch: 'feature/a',
          lane: 'a',
        })
      )._unsafeUnwrap();
      await runsRepo.updateInFlight(merged.id, {
        state: 'merged',
        prUrl: 'https://github.com/acme/repo/pull/101',
      });
      const poll = fakePoll();
      const launcher = fakeLauncher();
      await startWatcherWithProof({
        ports,
        github: fakeGithub(
          'acme/repo',
          [
            { number: 2, title: 'lane-a', url: 'u/2' },
            { number: 3, title: 'lane-b', url: 'u/3' },
            { number: 4, title: 'plain', url: 'u/4' },
          ],
          {
            labels: { 2: ['feature:a'], 3: ['feature:b'], 4: [] },
            baseCiByBranch: {
              'feature/a': red,
              'feature/b': { kind: 'green' },
              main: { kind: 'green' },
            },
          },
        ),
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });

      await poll.ticks[0]!();

      const startedTitles = launcher.calls
        .filter(isImplementerLaunch)
        .map((call) => call.body.title);
      expect(startedTitles).toEqual(['[Factory] #3 lane-b', '[Factory] #4 plain']);

      const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      const held = runs.find((r) => r.issueNumber === 2);
      expect(held).toMatchObject({
        state: 'requested',
        waitReason: { kind: 'base-incident', blockers: [], detail: 'feature/a' },
      });

      // The factory's own `main` base is healthy, so its blockedReason is not set.
      const settings = (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap();
      expect(settings?.blockedReason).toBeNull();
    });
  });

  // openspec factory-account-limit-pause, D4: the enabler's account usage limit.
  test("the enabler's account limit admits nothing, says why, and admits again once lifted", async () => {
    const factoryId = await enableFactory({ maxConcurrent: 2 });
    const pauses = createAccountPausesRepository();
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    (
      await pauses.noteLimit(
        { userId: 'alice', provider: 'claude' },
        { resetsAt, window: 'five_hour' },
      )
    )._unsafeUnwrap();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 2, title: 'b', url: 'u/2' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();
    expect(launcher.calls.filter(isImplementerLaunch)).toEqual([]);
    const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(runs.find((r) => r.issueNumber === 2)).toMatchObject({
      state: 'requested',
      waitReason: { kind: 'account-limit', blockers: [], detail: resetsAt },
    });
    const settings = (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap();
    expect(settings?.blockedReason).toContain('account usage limit');

    (await pauses.resume({ userId: 'alice', provider: 'claude' }))._unsafeUnwrap();
    await poll.ticks[0]!();
    expect(launcher.calls.filter(isImplementerLaunch).map((call) => call.body.title)).toEqual([
      '[Factory] #2 b',
    ]);
  });

  // Issue #799: before the limit cuts the runs in flight, nothing new starts.
  describe("the enabler's 5-hour usage", () => {
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const report = (utilization: number, over = {}) =>
      sendAccountEvent('alice', accountEvent(utilization, resetsAt, over));
    const usageWait: FactoryWaitReason = {
      kind: 'account-usage',
      blockers: [],
      detail: resetsAt,
    };

    async function watchTwo(opts: Parameters<typeof enableFactory>[0] = {}) {
      const factoryId = await enableFactory({ maxConcurrent: 1, ...opts });
      const poll = fakePoll();
      const launcher = fakeLauncher();
      await startWatcherWithProof({
        ports,
        github: fakeGithub('acme/repo', [
          { number: 2, title: 'b', url: 'u/2' },
          { number: 3, title: 'c', url: 'u/3' },
        ]),
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });
      const runOf = async (issue: number) =>
        (await createFactoryRunsRepository().list(factoryId))
          ._unsafeUnwrap()
          .find((run) => run.issueNumber === issue)!;
      const blockedReason = async () =>
        (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()!.blockedReason;
      const started = () =>
        launcher.calls.filter(isImplementerLaunch).map((call) => call.body.title);
      // A save schedules the factory again: the last poll is the live one.
      const tick = () => poll.ticks.at(-1)!();
      return { factoryId, tick, runOf, blockedReason, started };
    }

    test.each([90, 97.5])('at %p %% nothing new starts, and the factory says why', async (used) => {
      await report(used);
      const { tick, runOf, blockedReason, started } = await watchTwo();
      await tick();
      expect(started()).toEqual([]);
      expect(await runOf(2)).toMatchObject({ state: 'requested', waitReason: usageWait });
      const said = await blockedReason();
      expect(said).toContain('5-hour usage');
      expect(said).toContain('90 %');
      expect(said).toContain(resetsAt);
      expect(said).not.toMatch(/limit|was reached|cut/i);
    });

    test('below the threshold runs start', async () => {
      await report(89);
      const { tick, started, blockedReason } = await watchTwo();
      await tick();
      expect(started()).toEqual(['[Factory] #2 b']);
      expect(await blockedReason()).toBeNull();
    });

    test("the weekly window and another member's usage do not hold", async () => {
      await sendAccountEvent(
        'alice',
        accountEvent(null, null, {
          usage: {
            windows: [
              { key: 'five_hour', utilization: 10, resetsAt },
              { key: 'seven_day', utilization: 100, resetsAt },
              { key: 'seven_day_opus', utilization: 100, resetsAt },
            ],
            extraUsage: { utilization: 100 },
          },
        }),
      );
      await sendAccountEvent('bob', accountEvent(100, resetsAt));
      const { tick, started } = await watchTwo();
      await tick();
      expect(started()).toEqual(['[Factory] #2 b']);
    });

    test('a run in flight goes on; the queue says why it waits though no slot is free, until the usage drops', async () => {
      const { tick, runOf, started, blockedReason } = await watchTwo();
      await tick();
      expect(started()).toEqual(['[Factory] #2 b']);
      const inFlight = (await runOf(2)).state;

      await report(95);
      await tick();
      expect((await runOf(2)).state).toBe(inFlight);
      expect((await runOf(3)).waitReason).toEqual(usageWait);

      await report(20);
      await tick();
      expect((await runOf(3)).waitReason).toBeNull();
      expect(await blockedReason()).toBeNull();
      expect(started()).toEqual(['[Factory] #2 b']);
    });

    test('a queued run that had already started goes on', async () => {
      await report(95);
      const { factoryId, tick, runOf } = await watchTwo();
      (
        await createFactoryRunsRepository().start({
          factoryId,
          issueNumber: 2,
          threadIds: ['t-old'],
          state: 'requested',
        })
      )._unsafeUnwrap();
      await tick();
      expect((await runOf(2)).waitReason).toBeNull();
      expect((await runOf(2)).state).not.toBe('requested');
      expect((await runOf(3)).waitReason).toEqual(usageWait);
    });

    test('raising the threshold admits again, and any other save keeps the reason', async () => {
      await report(92);
      const { factoryId, tick, started, blockedReason } = await watchTwo();
      await tick();
      const settings = createFactorySettingsService();
      const save = async (input: { usageHoldPercent?: number; label?: string }) => {
        (await settings.save('alice', 'p1', { enabled: true, ...input }))._unsafeUnwrap();
        await rescheduleFactory(factoryId);
        await tick();
      };
      await save({ label: 'ready' });
      expect(started()).toEqual([]);
      expect(await blockedReason()).toContain('5-hour usage');

      await save({ usageHoldPercent: 93 });
      expect(started()).toEqual(['[Factory] #2 b']);
      expect(await blockedReason()).toBeNull();
    });

    test('while the usage holds no trigger fires', async () => {
      await report(95);
      const { factoryId, tick } = await watchTwo();
      const triggers = createFactoryTriggersRepository({
        newId: () => 'trigger-1',
        now: () => new Date(Date.now() - 61_000),
      });
      (
        await triggers.save({
          factoryId,
          name: 'nightly',
          schedule: '* * * * *',
          flowName: 'issue-to-merge',
          inputs: {},
          enabled: true,
        })
      )._unsafeUnwrap();
      const scheduled = async () =>
        (await createFactoryRunsRepository().list(factoryId))
          ._unsafeUnwrap()
          .filter((run) => run.source === 'schedule').length;
      await tick();
      expect(await scheduled()).toBe(0);
      await report(5);
      await tick();
      expect(await scheduled()).toBe(1);
    });

    test('an account-limit pause is the one shown when both apply', async () => {
      await report(100);
      (
        await createAccountPausesRepository().noteLimit(
          { userId: 'alice', provider: 'claude' },
          { resetsAt, window: 'five_hour' },
        )
      )._unsafeUnwrap();
      const { tick, runOf, blockedReason } = await watchTwo();
      await tick();
      expect((await runOf(2)).waitReason?.kind).toBe('account-limit');
      expect(await blockedReason()).toContain('account usage limit');
    });
  });

  // Change factory-agent-roles, D13: the factory's own limit for a stage.
  test('a stage limit of one: the second run waits for the implement slot while the first works', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 2, stageLimits: { implement: 1 } });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [
        { number: 1, title: 'a', url: 'u/1' },
        { number: 2, title: 'b', url: 'u/2' },
      ]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    // Both issues are admitted (two runs in flight), one agent is working.
    const runs = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(runs).toHaveLength(2);
    expect(launcher.calls).toHaveLength(1);
    const waiters = testDb.sqlite
      .query('SELECT group_key, holder FROM workflow_concurrency_waiters')
      .all() as Array<{ group_key: string; holder: string }>;
    expect(waiters.map((waiter) => waiter.group_key)).toEqual([`implement:${factoryId}`]);
  });

  test('without a stage limit both runs work at once', async () => {
    await enableFactory({ maxConcurrent: 2 });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [
        { number: 1, title: 'a', url: 'u/1' },
        { number: 2, title: 'b', url: 'u/2' },
      ]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(2);
  });

  // Change factory-agent-roles, D8: waiting for the repository's merge slot is in
  // flight, so a full merge lane slows admissions instead of piling up pull requests.
  test('runs waiting for the merge slot hold their slots: no issue is admitted', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 2 });
    const runs = createFactoryRunsRepository();
    for (const issueNumber of [1, 2]) {
      const run = (await runs.start({ factoryId, issueNumber }))._unsafeUnwrap();
      await runs.updateInFlight(run.id, { state: 'merging' });
    }
    const issues = [
      { number: 1, title: 'a', url: 'u/1' },
      { number: 2, title: 'b', url: 'u/2' },
      { number: 3, title: 'c', url: 'u/3' },
    ];
    const start = async () => {
      const poll = fakePoll();
      const launcher = fakeLauncher();
      await startWatcherWithProof({
        ports,
        github: fakeGithub('acme/repo', issues),
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: pendingThreads,
      });
      await poll.ticks[0]!();
      return launcher.calls.map((call) => call.body.title);
    };

    expect(await start()).not.toContain('[Factory] #3 c');

    // One of them parks for a person: its slot is free and the next issue comes in.
    stopFactoryWatcher();
    const [first] = (await runs.inFlight(factoryId))._unsafeUnwrap();
    await runs.updateInFlight(first!.id, { state: 'waiting_human' });
    expect(await start()).toContain('[Factory] #3 c');
  });

  test('a factory whose enabler lost steer access is turned off and starts nothing', async () => {
    seedProject(testDb.db, { id: 'bob-project', userId: 'bob', path: '/tmp/bob' });
    seedProjectMember(testDb.db, { projectId: 'bob-project', userId: 'alice', role: 'member' });
    const settings = createFactorySettingsService();
    (await settings.save('alice', 'bob-project', { enabled: true }))._unsafeUnwrap();
    // Demoted to viewer after turning the factory on.
    testDb.sqlite.query("UPDATE project_members SET role = 'viewer' WHERE user_id = 'alice'").run();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
    expect((await settings.get('alice', 'bob-project'))._unsafeUnwrap()?.enabled).toBe(false);
    expect(scheduledFactoryCount()).toBe(0);
  });

  test('a factory whose enabler was banned is turned off and starts nothing', async () => {
    await enableFactory();
    testDb.sqlite.query("UPDATE user SET banned = 1 WHERE id = 'alice'").run();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
    expect(scheduledFactoryCount()).toBe(0);
  });

  test('the settings say why the factory is blocked, and clear it once it is not', async () => {
    await enableFactory();
    const poll = fakePoll();
    let repo: string | null = null;
    const github = { ...fakeGithub('acme/repo', []), resolveRepo: async () => repo };
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });
    const blocked = async () =>
      (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()!.blockedReason;

    await poll.ticks[0]!();
    expect(await blocked()).toContain('Waiting for your runner');

    repo = 'acme/repo';
    await poll.ticks[0]!();
    expect(await blocked()).toBeNull();
  });

  test('an issue whose agent could not start is reported as the block', async () => {
    await enableFactory();
    const poll = fakePoll();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('acme/repo', [{ number: 7, title: 'Fix it', url: 'u/7' }]),
      createPoll: poll.createPoll,
      launch: fakeLauncher('offline').launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    const settings = (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()!;
    expect(settings.blockedReason).toContain('Issue #7 could not start');
    expect(settings.blockedReason).toContain('offline');
  });

  test('skips the tick when the repo cannot be resolved', async () => {
    await enableFactory();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub(null, [{ number: 1, title: 'a', url: 'u/1' }]),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });

    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(0);
  });
});

describe('factory flow', () => {
  const issue7 = [{ number: 7, title: 'Fix it', url: 'u/7' }];

  async function runFlow(
    script: GithubScript,
    waitThread: (id: string, signal: AbortSignal) => Promise<any>,
    /** What a thread's last message is (a reviewer's verdict); default: every review passes. */
    lastThreadMessage: (threadId: string) => Promise<string | null> = passingReview,
  ) {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const github = fakeGithub('o/r', issue7, script);
    const notices: Array<{ title: string; body: string }> = [];
    const followUps: Array<{ threadId: string; content: string; expectedBranch?: string }> = [];
    const cleanups: Array<{ userId: string; threadIds: string[] }> = [];
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread,
      lastThreadMessage,
      cleanupMerged: async (userId, threadIds) => {
        cleanups.push({ userId, threadIds });
      },
      cleanupUnchanged: async (userId, threadIds) => {
        cleanups.push({ userId, threadIds });
        return script.unsavedWork
          ? [
              {
                threadId: 't-1',
                worktreePath: '/wt/t-1',
                dirtyFileCount: 3,
                unpushedCommitCount: 0,
              },
            ]
          : [];
      },
      notify: async (_userId, notice) => notices.push(notice),
      followUp: async (_userId, threadId, content, expectedBranch) => {
        followUps.push({ threadId, content, expectedBranch });
        return ok(undefined);
      },
    });
    await poll.ticks[0]!();
    return { factoryId, launcher, github, poll, notices, followUps, cleanups };
  }

  test('a completed agent step goes on to the pull request, green CI and the merge', async () => {
    const { factoryId, github } = await runFlow({}, finishedThreads('completed'));
    const run = await eventually(factoryId, (r) => r.state === 'merged');
    expect(run).toMatchObject({ prUrl: 'https://github.com/o/r/pull/9', threadIds: ['t-1'] });
    expect(github.merges).toBe(1);
  });

  test('a run prepares its implement worktree with the agent held, then sends the prompt (worktree-setup-queue)', async () => {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const base = fakeLauncher();
    // The runner holds the implement agent: its thread waits idle with its worktree.
    const launch = async (input: StartThreadInput): Promise<LaunchResult> => {
      const launched = await base.launch(input);
      if (launched.isOk() && input.body.holdAgent) {
        seedThread(testDb.db, {
          id: launched.value.threadId,
          projectId: String(input.body.projectId),
          userId: input.userId,
          title: String(input.body.title),
          status: 'idle',
          source: 'factory',
        });
      }
      return launched;
    };
    const followUps: Array<{ threadId: string; content: string }> = [];
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', issue7, {}),
      createPoll: poll.createPoll,
      launch,
      resolveRuntime,
      waitThread: finishedThreads('completed'),
      setupStatus: async () => ({ phase: 'done' }),
      followUp: async (_userId, threadId, content) => {
        followUps.push({ threadId, content });
        return ok(undefined);
      },
    });
    await poll.ticks[0]!();

    const run = await eventually(factoryId, (r) => r.state === 'merged');
    const [implement] = base.calls;
    expect(implement!.body).toMatchObject({ holdAgent: true, requireSetup: true });
    // Its prompt reached the held thread as its first message, once.
    expect(followUps).toEqual([{ threadId: 't-1', content: String(implement!.body.prompt) }]);
    expect(run.threadIds).toEqual(['t-1']);
  });

  test("a merge cleans up the run's worktrees on the enabler's runner", async () => {
    const { factoryId, cleanups } = await runFlow({}, finishedThreads('completed'));
    await eventually(factoryId, (r) => r.state === 'merged');
    for (let i = 0; i < 100 && cleanups.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // The implementing thread's worktree, the triage agent's and the reviewer's.
    expect(cleanups).toEqual([
      {
        userId: 'alice',
        threadIds: ['t-1', expect.stringMatching(/^tri-\d+$/), expect.stringMatching(/^rev-\d+$/)],
      },
    ]);
  });

  // Change factory-agent-roles, D8: the server merges by rule and asks no agent
  // about a failure that is not code.
  test('a merge a branch rule refuses leaves the run for a person and starts no agent', async () => {
    const { factoryId, github, followUps, launcher } = await runFlow(
      {
        merge: {
          kind: 'not-mergeable',
          reason: 'At least 1 approving review is required by reviewers with write access.',
        },
      },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(run.currentStep).toBe('merge');
    expect(run.failureReason).toContain('At least 1 approving review is required');
    expect(github.merges).toBe(1);
    // Nobody was asked to fix it: no follow-up to the implementer, no new thread.
    expect(followUps).toEqual([]);
    expect(launcher.calls).toHaveLength(1);
  });

  // Change factory-agent-roles: the review gate, through the real flow runner.
  test('a review that keeps failing sends its findings to the implementer, then leaves the run for a person', async () => {
    const failing = [
      '```json',
      JSON.stringify({
        sha: 'sha-head',
        verdict: 'fail',
        findings: [{ severity: 'high', title: 'Negative numbers are dropped', path: 'src/sum.ts' }],
        criteria: ['C0', 'C1'].map((id) => ({
          id,
          status: 'unverified',
          note: 'The change is wrong elsewhere',
        })),
      }),
      '```',
    ].join('\n');
    const { factoryId, github, followUps, launcher } = await runFlow(
      {},
      finishedThreads('completed'),
      // Triage is ready; the reviewer fails the change.
      async (id) => (id.startsWith('tri-') ? passingReview(id) : failing),
    );
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(github.merges).toBe(0);
    expect(run.currentStep).toBe('review');
    expect(run.failureReason).toContain('loop exhausted');
    expect(run.reviews).toMatchObject([{ sha: 'sha-head', verdict: 'fail' }]);
    // One implementing thread; the findings reached it as follow-ups, twice (three reviews).
    expect(launcher.calls).toHaveLength(1);
    expect(followUps).toHaveLength(2);
    expect(followUps.every((f) => f.threadId === 't-1')).toBe(true);
    expect(followUps[0]!.content).toContain('[high] src/sum.ts: Negative numbers are dropped');
    // The reviewer is never a step of the implementing thread.
    expect(run.threadIds.every((id) => id === 't-1')).toBe(true);
  });

  test('a reviewer that answers in prose leaves the run for a person: "review gave no verdict"', async () => {
    const { factoryId, github } = await runFlow({}, finishedThreads('completed'), async (id) =>
      id.startsWith('tri-') ? passingReview(id) : 'The change looks fine to me.',
    );
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(run.failureReason).toBe('review gave no verdict');
    expect(run.currentStep).toBe('review');
    expect(github.merges).toBe(0);
  });

  const red: CiState = {
    kind: 'failing',
    checks: [{ name: 'test', conclusion: 'failure', excerpt: 'expected 1, got 2' }],
  };

  test('red CI continues the implement thread with the failing log, then merges once green', async () => {
    const { factoryId, launcher, github, followUps } = await runFlow(
      { ci: [red, { kind: 'green' }] },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'merged');
    // The fix is a follow-up on the implement thread, keeping its context.
    expect(launcher.calls).toHaveLength(1);
    expect(run.threadIds).toEqual(['t-1', 't-1']);
    expect(followUps.map((f) => f.threadId)).toEqual(['t-1']);
    const fix = followUps[0]!.content;
    expect(fix).toContain('expected 1, got 2');
    expect(fix).toContain(`push to \`factory/issue-7-${run.id.slice(0, 8)}\``);
    // The fix only runs while the worktree is still on the run's branch.
    expect(followUps[0]!.expectedBranch).toBe(`factory/issue-7-${run.id.slice(0, 8)}`);
    expect(github.merges).toBe(1);
  });

  test('CI still red after the fix attempts waits for the member, notified, without merging', async () => {
    const { factoryId, launcher, github, notices, followUps } = await runFlow(
      { ci: red },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    // The implement agent plus two fixes on its thread: three looks at the CI in all.
    expect(launcher.calls).toHaveLength(1);
    expect(followUps).toHaveLength(2);
    expect(github.merges).toBe(0);
    expect(run.currentStep).toBe('ci');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.title).toBe('Issue #7 needs you');
  });

  // The PR #342 retry: a 0security status in `error` sent the agent to "fix"
  // a billing check. Checks that could not run now wait for the member.
  test('checks that could not run wait for the member without a fix attempt', async () => {
    const blocked: CiState = {
      kind: 'blocked',
      checks: [{ name: '0security - PR Security', conclusion: 'error', excerpt: 'add a card' }],
    };
    const { factoryId, github, followUps, notices } = await runFlow(
      { ci: blocked },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(followUps).toHaveLength(0);
    expect(github.merges).toBe(0);
    expect(run.currentStep).toBe('ci');
    expect(run.failureReason).toContain('0security - PR Security');
    expect(notices).toHaveLength(1);
  });

  test('a failed agent thread fails the run before any pull request step', async () => {
    const { factoryId } = await runFlow({}, finishedThreads('failed'));
    const run = await eventually(factoryId, (r) => r.state === 'failed');
    expect(run.prUrl).toBeNull();
  });

  test('an agent that opened no pull request fails the run', async () => {
    const { factoryId } = await runFlow({ pr: false }, finishedThreads('completed'));
    await eventually(factoryId, (r) => r.state === 'failed');
  });

  // Issue #236: an index issue with nothing to change stayed "waiting for you"
  // at the pull-request step, as if its run had failed.
  test('an agent that rightly changed nothing ends the run as no_change and hands the issue back', async () => {
    const { factoryId, github, cleanups, poll, launcher, notices } = await runFlow(
      { pr: false, branchAhead: false },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'no_change');
    expect(run.failureReason).toBeNull();
    expect(run.currentStep).toBe('pull-request');
    expect(run.completedAt).not.toBeNull();
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]!.issue).toBe(7);
    expect(github.comments[0]!.body).toStartWith(NO_CHANGE_LINE);
    expect(cleanups).toEqual([{ userId: 'alice', threadIds: ['t-1'] }]);
    expect(github.merges).toBe(0);
    // Out of the label queue and marked for a person; nobody is told to act.
    expect(github.relabels).toEqual([{ issue: 7, remove: 'ready-for-agent', add: 'needs-triage' }]);
    expect(notices).toEqual([]);
    // Even if the label stayed, a later tick does not admit the issue again.
    await poll.ticks[0]!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(launcher.calls).toHaveLength(1);
    const all = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(all).toHaveLength(1);
  });

  test('a "no change" run that left unsaved work waits for a person and keeps its label', async () => {
    const { factoryId, github, poll, launcher } = await runFlow(
      { pr: false, branchAhead: false, unsavedWork: true },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(run.failureReason).toBe('no change');
    expect(run.currentStep).toBe('pull-request');
    expect(github.comments[0]!.body).toContain('/wt/t-1');
    expect(github.relabels).toEqual([]);
    // Parked, it still holds its issue: a later tick does not admit it again.
    await poll.ticks[0]!();
    expect(launcher.calls).toHaveLength(1);
  });

  test('a run that ended as no_change can be retried with a new agent', async () => {
    const { factoryId, launcher } = await runFlow(
      { pr: false, branchAhead: false },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.state === 'no_change');

    const retried = await createFactoryRunControl().retry(factoryId, run.id);

    expect(retried._unsafeUnwrap()).toMatchObject({ state: 'queued', threadIds: [] });
    await eventually(factoryId, () => launcher.calls.length === 2);
  });

  // Issue #343: the factory thread shows the run's step chain and why it
  // failed, which were only in the server log.
  test('a failed run records its flow steps, the step it failed at and why', async () => {
    const { factoryId } = await runFlow({ pr: false }, finishedThreads('completed'));
    const run = await eventually(factoryId, (r) => r.state === 'failed');
    expect(run.flowSteps).toEqual([
      'triage',
      'specify',
      'implement',
      'pull-request',
      'integrate',
      'address',
      'regression-proof',
      'ci',
      'review',
      'merge',
    ]);
    expect(run.currentStep).toBe('pull-request');
    expect(run.failureReason).toContain('No open pull request');
  });

  describe('admission needs a proof-ready flow (task 4.6)', () => {
    const blocked = async () =>
      (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()!.blockedReason;
    const runsOf = async (factoryId: string) =>
      (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();

    /** The issue waits in the queue, saying why. */
    const waitingForRules = (runs: FactoryRunView[]) =>
      runs.map((run) => ({ state: run.state, wait: run.waitReason?.kind }));

    test('the built-in flow, with no proof rules, admits nothing and says why', async () => {
      const { factoryId, launcher } = await runFlow({ builtInFlow: true }, pendingThreads);
      expect(waitingForRules(await runsOf(factoryId))).toEqual([
        { state: 'requested', wait: 'proof-not-configured' },
      ]);
      expect(launcher.calls).toHaveLength(0);
      expect(await blocked()).toContain('Regression proof not configured');
    });

    test('once rules are added the issue is admitted and the blocker clears', async () => {
      const script: GithubScript = { builtInFlow: true };
      const { factoryId, poll } = await runFlow(script, pendingThreads);
      expect(waitingForRules(await runsOf(factoryId))).toEqual([
        { state: 'requested', wait: 'proof-not-configured' },
      ]);
      script.builtInFlow = false;
      await poll.ticks[0]!();
      const [run, ...others] = await runsOf(factoryId);
      expect(others).toEqual([]);
      expect(run!.state).not.toBe('requested');
      expect(await blocked()).toBeNull();
    });

    test('a merge that opts out of the proof is admitted without rules', async () => {
      const flowFiles = proofReadyFlowFiles();
      const optOut = flowFiles['.funny/workflows/issue-to-merge.yaml']!.replace(
        /      rules:\n.*\n.*\n/,
        '',
      ).replace('    merge:', '    merge:\n      require_regression_proof: false');
      expect(optOut).not.toContain('    regression_proof:\n      rules:');
      const { factoryId } = await runFlow(
        { files: { '.funny/workflows/issue-to-merge.yaml': optOut } },
        pendingThreads,
      );
      expect(await runsOf(factoryId)).toHaveLength(1);
    });

    test('a run in flight goes on when its flow stops being proof-ready', async () => {
      const script: GithubScript = {};
      const { factoryId, poll } = await runFlow(script, pendingThreads);
      const [admitted] = await runsOf(factoryId);
      script.builtInFlow = true;
      await poll.ticks[0]!();
      const [still] = await runsOf(factoryId);
      expect(still!.id).toBe(admitted!.id);
      expect(still!.state).toBe(admitted!.state);
    });
  });

  test('a merged run has its steps and no failure reason', async () => {
    const { factoryId } = await runFlow({}, finishedThreads('completed'));
    const run = await eventually(factoryId, (r) => r.state === 'merged');
    expect(run.flowSteps).toEqual([
      'triage',
      'specify',
      'implement',
      'pull-request',
      'integrate',
      'address',
      'regression-proof',
      'ci',
      'review',
      'merge',
    ]);
    expect(run.failureReason).toBeNull();
  });

  test('auto-merge enabled leaves the run for a person instead of claiming a merge', async () => {
    const { factoryId } = await runFlow(
      { merge: { kind: 'auto-merge-enabled', method: 'squash' } },
      finishedThreads('completed'),
    );
    await eventually(factoryId, (r) => r.state === 'waiting_human');
  });

  describe('a merge group shared by the runs of one repository (end to end, task 6.2)', () => {
    const GROUPED_FLOW = [
      'name: issue-to-merge',
      'inputs:',
      '  repo: { type: string, required: true }',
      '  issue_number: { type: string, required: true }',
      '  branch: { type: string, required: true }',
      'nodes:',
      '  - id: implement',
      '    spawn_agent:',
      '      prompt: Implement {{issue_number}} on {{branch}}',
      '  - id: pull-request',
      '    depends_on: [implement]',
      '    create_pr: { title: t }',
      '  - id: ci',
      '    depends_on: [pull-request]',
      '    wait_ci: {}',
      '  - id: merge',
      '    depends_on: [ci]',
      // No concurrency here: the factory puts every merge in the repository's lane.
      '    merge: { method: squash, require_regression_proof: false, require_review: false }',
    ].join('\n');
    const twoIssues = [
      { number: 1, title: 'a', url: 'u/1' },
      { number: 2, title: 'b', url: 'u/2' },
    ];

    const rows = (table: string) =>
      testDb.sqlite.query(`SELECT group_key, holder FROM ${table}`).all() as Array<{
        group_key: string;
        holder: string;
      }>;

    async function allRuns(factoryId: string) {
      return (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    }

    async function until(check: () => Promise<boolean> | boolean, what: string) {
      for (let i = 0; i < 400; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`never: ${what}`);
    }

    /** A merge hold the test releases. */
    function mergeHold() {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      return { hold: () => released, release };
    }

    async function startGrouped(hold: ReturnType<typeof mergeHold>) {
      const factoryId = await enableFactory({ maxConcurrent: 2 });
      const poll = fakePoll();
      const launcher = fakeLauncher();
      const github = fakeGithub('o/r', twoIssues, {
        files: { '.funny/workflows/issue-to-merge.yaml': GROUPED_FLOW },
        mergeHold: hold.hold,
      });
      const start = () =>
        startWatcherWithProof({
          ports,
          github,
          createPoll: poll.createPoll,
          launch: launcher.launch,
          resolveRuntime,
          waitThread: finishedThreads('completed'),
          followUp: async () => ok(undefined),
        });
      await start();
      await poll.ticks[0]!();
      return { factoryId, poll, launcher, github, start };
    }

    test('two runs merge one after the other, the second waiting on the database lease', async () => {
      const hold = mergeHold();
      const { factoryId, github, launcher } = await startGrouped(hold);

      // One run merges (its merge held); the other reached merge and waits for the slot.
      await until(() => rows('workflow_concurrency_waiters').length === 1, 'a waiter');
      expect(github.merges).toBe(1);
      const [lease] = rows('workflow_concurrency_leases');
      // The lane of the repository and its base branch, though the flow declares none.
      expect(lease?.group_key).toBe('merge:o/r:main');
      const [waiter] = rows('workflow_concurrency_waiters');
      expect(waiter?.group_key).toBe('merge:o/r:main');
      // Holders are `<runId>/<node>/<visit>`: the lease and the waiter are the two runs.
      const runs = await allRuns(factoryId);
      const runOf = (holder?: string) => holder?.split('/')[0];
      expect(new Set([runOf(lease?.holder), runOf(waiter?.holder)])).toEqual(
        new Set(runs.map((r) => r.id)),
      );
      await until(
        async () => (await allRuns(factoryId)).every((r) => r.currentStep === 'merge'),
        'both runs at merge (the waiting one reported by waiting_slot)',
      );
      expect((await allRuns(factoryId)).every((r) => r.state !== 'merged')).toBe(true);
      expect(github.merges).toBe(1);

      hold.release();
      await until(
        async () => (await allRuns(factoryId)).every((r) => r.state === 'merged'),
        'both runs merged',
      );
      expect(github.merges).toBe(2);
      expect(launcher.calls).toHaveLength(2);
      expect(rows('workflow_concurrency_leases')).toHaveLength(0);
      expect(rows('workflow_concurrency_waiters')).toHaveLength(0);
    });

    test('two runs of different lanes reach merge at once, each taking its own merge lane (4.4)', async () => {
      const hold = mergeHold();
      const factoryId = await enableFactory({ maxConcurrent: 2 });
      const poll = fakePoll();
      const launcher = fakeLauncher();
      const github = fakeGithub('o/r', twoIssues, {
        labels: { 1: ['feature:a'], 2: ['feature:b'] },
        files: { '.funny/workflows/issue-to-merge.yaml': GROUPED_FLOW },
        mergeHold: hold.hold,
      });
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: launcher.launch,
        resolveRuntime,
        waitThread: finishedThreads('completed'),
        followUp: async () => ok(undefined),
      });
      await poll.ticks[0]!();

      await until(() => github.merges === 2, 'both runs merging concurrently');
      expect(rows('workflow_concurrency_waiters')).toHaveLength(0);
      expect(
        rows('workflow_concurrency_leases')
          .map((row) => row.group_key)
          .sort(),
      ).toEqual(['merge:o/r:feature/a', 'merge:o/r:feature/b']);

      hold.release();
      await until(
        async () => (await allRuns(factoryId)).every((r) => r.state === 'merged'),
        'both lane runs merged',
      );
      expect(rows('workflow_concurrency_leases')).toHaveLength(0);
    });

    test('a restart while one run merges and the other waits resumes both without a second agent thread', async () => {
      const hold = mergeHold();
      const { factoryId, github, launcher, poll, start } = await startGrouped(hold);
      await until(() => rows('workflow_concurrency_waiters').length === 1, 'a waiter');

      // The server stops mid-run: the held merge finishes on its own, the waiter leaves.
      stopFactoryWatcher();
      hold.release();
      await start();
      await poll.ticks.at(-1)!();

      await until(
        async () => (await allRuns(factoryId)).every((r) => r.state === 'merged'),
        'both runs merged after the restart',
      );
      // One agent thread per issue: the resumed runs adopted theirs from the journal.
      expect(launcher.calls).toHaveLength(2);
      expect(github.merges).toBeGreaterThanOrEqual(2);
      expect(rows('workflow_concurrency_leases')).toHaveLength(0);
    });
  });

  test("the repository's default-branch copy of the flow replaces the built-in", async () => {
    const custom = [
      'name: issue-to-merge',
      'inputs:',
      '  issue_number: { type: string, required: true }',
      'nodes:',
      '  - id: only',
      '    spawn_agent:',
      '      prompt: CUSTOM {{issue_number}}',
    ].join('\n');
    const { factoryId, launcher, github } = await runFlow(
      { files: { '.funny/workflows/issue-to-merge.yaml': custom } },
      finishedThreads('completed'),
    );
    await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(launcher.calls[0]!.body.prompt).toBe(`CUSTOM 7\n\n${FINDINGS_INSTRUCTION}`);
    // Read for the admission check and for the run: only ever the default branch's copy.
    expect([...new Set(github.fileReads)]).toEqual([
      '.funny/factory.yaml',
      '.funny/workflows/issue-to-merge.yaml',
    ]);
  });

  test("a run records the auto-merge policy its gate reads, the repository's .funny/factory.yaml applied (#619)", async () => {
    // The stored setting is the default (`low_risk`); the repository's file says `all`.
    const { factoryId } = await runFlow(
      { files: { '.funny/factory.yaml': 'auto_merge: all\n' } },
      finishedThreads('completed'),
    );
    const run = await eventually(factoryId, (r) => r.autoMerge !== null);
    expect(run.autoMerge).toBe('all');
    // So a high-risk head of this run is never said to wait for an approval.
    expect(
      factoryRunActiveWait(
        {
          ...run,
          state: 'reviewing',
          currentStep: 'merge',
          reviews: [{ sha: 'h', verdict: 'pass', findings: [], reviewedAt: 'now' }],
          risk: { headSha: 'h', level: 'high' },
        },
        NO_FACTORY_RUN_WAIT_CONTEXT,
      ),
    ).toBeNull();
  });

  test('a flow with a parse warning is logged and still runs', async () => {
    const custom = [
      'name: issue-to-merge',
      'inputs:',
      '  issue_number: { type: string, required: true }',
      'nodes:',
      '  - id: only',
      '    spawn_agent:',
      '      prompt: CUSTOM {{issue_number}}',
      '    on_error: continue',
      '  - id: after',
      '    depends_on: [only]',
      '    notify: { message: done }',
    ].join('\n');
    const warned: Array<{ message: unknown; meta: unknown }> = [];
    const record = (message: unknown, meta?: unknown) => {
      warned.push({ message, meta });
      return log;
    };
    // SAFETY: the factory calls log.warn(message, meta); `record` takes exactly that shape.
    const warn = spyOn(log, 'warn').mockImplementation(record as typeof log.warn);
    try {
      const { factoryId, launcher } = await runFlow(
        { files: { '.funny/workflows/issue-to-merge.yaml': custom } },
        finishedThreads('completed'),
      );
      await eventually(factoryId, (r) => r.state !== 'queued' && r.state !== 'working');
      expect(launcher.calls[0]!.body.prompt).toBe(`CUSTOM 7\n\n${FINDINGS_INSTRUCTION}`);
      const logged = warned.find((w) => w.message === 'Issue factory flow has a warning');
      expect(logged?.meta).toMatchObject({
        flow: 'issue-to-merge',
        path: 'nodes.1.trigger_rule',
        warning: expect.stringContaining('"after" is skipped if "only" fails'),
      });
    } finally {
      warn.mockRestore();
    }
  });

  test('the built-in issue-to-pr flow leaves the open pull request for a person', async () => {
    const factoryId = await enableFactory({ flowName: 'issue-to-pr' });
    const poll = fakePoll();
    const github = fakeGithub('o/r', issue7);
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime,
      waitThread: finishedThreads('completed'),
    });
    await poll.ticks[0]!();
    const run = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(run.prUrl).toBe('https://github.com/o/r/pull/9');
    expect(github.merges).toBe(0);
  });

  test('an unknown flow is refused before any agent starts', async () => {
    const factoryId = await enableFactory({ flowName: 'no-such-flow' });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', issue7),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: finishedThreads('completed'),
    });
    await poll.ticks[0]!();
    await eventually(factoryId, (r) => r.state === 'failed');
    expect(launcher.calls).toHaveLength(0);
  });

  test('an invalid repository flow fails the run without starting an agent', async () => {
    const { factoryId, launcher } = await runFlow(
      { files: { '.funny/workflows/issue-to-merge.yaml': 'name: [' } },
      finishedThreads('completed'),
    );
    await eventually(factoryId, (r) => r.state === 'failed');
    expect(launcher.calls).toHaveLength(0);
  });

  async function seedInFlightRun(threadIds: string[]) {
    const factoryId = await enableFactory();
    await createFactoryRunsRepository().start({
      factoryId,
      issueNumber: 7,
      threadIds,
      state: 'working',
      currentStep: 'implement',
    });
    return factoryId;
  }

  test('after a restart a run resumes from its finished thread without starting another', async () => {
    seedThread(testDb.db, { id: 't-done', projectId: 'p1', userId: 'alice', status: 'completed' });
    const factoryId = await seedInFlightRun(['t-done']);
    const poll = fakePoll();
    const launcher = fakeLauncher();
    // The real wait: it reads the thread's persisted status.
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
    });

    await poll.ticks[0]!();

    await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(0);
  });

  // openspec factory-lanes, D2 and D3: a resumed run reads its recorded base, not the setting.
  test('after a restart a run still uses the base branch recorded on it', async () => {
    seedThread(testDb.db, { id: 't-done', projectId: 'p1', userId: 'alice', status: 'completed' });
    const factoryId = await enableFactory();
    await createFactoryRunsRepository().start({
      factoryId,
      issueNumber: 7,
      threadIds: ['t-done'],
      state: 'working',
      currentStep: 'implement',
      baseBranch: 'feature/a',
    });
    const poll = fakePoll();
    const github = fakeGithub('o/r', [], { mergeInto: { branch: 'main' } });
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime,
    });

    await poll.ticks[0]!();

    const run = await eventually(factoryId, (r) => r.state === 'merged');
    expect(run.baseBranch).toBe('feature/a');
    // Every read of the base made for the run answered its own branch; with no
    // recent merge into `main`, the sentinel did not read `main` either.
    expect(github.baseBranches).toContain('feature/a');
    expect(github.baseBranches.filter((branch) => branch !== 'feature/a')).toEqual([]);
  });

  // openspec factory-lanes, D9: GitHub closes an issue only on a merge into the default branch.
  describe('the issue of a run merged into a lane', () => {
    async function mergeRun(
      lane: { baseBranch: string; lane: string | null },
      script: GithubScript = {},
    ) {
      seedThread(testDb.db, {
        id: 't-done',
        projectId: 'p1',
        userId: 'alice',
        status: 'completed',
      });
      const factoryId = await enableFactory();
      await createFactoryRunsRepository().start({
        factoryId,
        issueNumber: 7,
        threadIds: ['t-done'],
        state: 'working',
        currentStep: 'implement',
        ...lane,
      });
      const poll = fakePoll();
      const github = fakeGithub('o/r', [], { mergeInto: { branch: 'dev' }, ...script });
      await startWatcherWithProof({
        ports,
        github,
        createPoll: poll.createPoll,
        launch: fakeLauncher().launch,
        resolveRuntime,
      });
      await poll.ticks[0]!();
      await eventually(factoryId, (r) => r.state === 'merged');
      // The close follows the merge without holding the flow.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { github, factoryId };
    }

    test('is closed by the factory, with a comment naming the branch', async () => {
      const { github } = await mergeRun({ baseBranch: 'feature/a', lane: 'a' });
      expect(github.closedIssues).toEqual([7]);
      const told = github.comments.filter((comment) => comment.issue === 7).map((c) => c.body);
      expect(told.some((body) => body.includes('feature/a'))).toBe(true);
    });

    test("a run on the factory's own branch leaves its issue to GitHub", async () => {
      const { github } = await mergeRun({ baseBranch: 'dev', lane: null });
      expect(github.closedIssues).toEqual([]);
    });

    test('a close GitHub refuses leaves the run merged', async () => {
      const { github, factoryId } = await mergeRun(
        { baseBranch: 'feature/a', lane: 'a' },
        { closeRefused: true },
      );
      expect(github.closedIssues).toEqual([]);
      const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      expect(run!.state).toBe('merged');
    });

    test('an issue closed already gets no second comment', async () => {
      const { github } = await mergeRun({ baseBranch: 'feature/a', lane: 'a' }, { closed: [7] });
      expect(github.closedIssues).toEqual([]);
      expect(github.comments.filter((c) => c.body.includes('feature/a'))).toEqual([]);
    });
  });

  test('a run starting for the first time checkpoints its implement thread in the journal', async () => {
    // #449: a new run (no journal, no thread, no launch marker) took the
    // replay path, so implement checkpointed nothing; a restart during it then
    // re-sent the prompt as a follow-up and took the running turn's end for
    // the step's end.
    const factoryId = await seedInFlightRun([]);
    const [seeded] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: finishedThreads('completed'),
    });

    await poll.ticks[0]!();

    const run = await eventually(factoryId, (r) => r.state === 'merged');
    const implement = (await createWorkflowJournalRepository().load(seeded!.id))
      ._unsafeUnwrap()
      .filter((e) => e.nodeId === 'implement');
    expect(implement.map((e) => e.data)).toEqual([{ phase: 'thread', threadId: run.threadIds[0] }]);
  });

  test('a resumed run adopts through the journal the thread its implement step checkpointed', async () => {
    // The implement step started t-impl and checkpointed it; the server then
    // stopped before recording the thread in the run (no thread_ids, no marker).
    const factoryId = await seedInFlightRun([]);
    const [seeded] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    await createWorkflowJournalRepository().record({
      runId: seeded!.id,
      nodeId: 'implement',
      visit: '1',
      attempt: 1,
      status: 'running',
      data: { phase: 'thread', threadId: 't-impl' },
      startedAt: Date.now(),
    });
    seedThread(testDb.db, { id: 't-impl', projectId: 'p1', userId: 'alice', status: 'completed' });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
    });

    await poll.ticks[0]!();

    const run = await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(0);
    expect(run.threadIds).toEqual(['t-impl']);
    const implement = (await createWorkflowJournalRepository().load(seeded!.id))
      ._unsafeUnwrap()
      .filter((e) => e.nodeId === 'implement')
      .map((e) => [e.attempt, e.status]);
    expect(implement).toEqual([
      [1, 'running'],
      [2, 'succeeded'],
    ]);
  });

  test('a resumed run adopts the thread an interrupted launch started', async () => {
    const factoryId = await seedInFlightRun([]);
    const runs = createFactoryRunsRepository();
    const [seeded] = (await runs.list(factoryId))._unsafeUnwrap();
    const launchedAt = new Date().toISOString();
    await runs.update(seeded!.id, { launchStartedAt: launchedAt });
    // The runner created the thread, but the server crashed before recording it.
    seedThread(testDb.db, {
      id: 't-orphan',
      projectId: 'p1',
      userId: 'alice',
      status: 'completed',
      source: 'factory',
      title: '[Factory] #7 Issue 7',
      createdAt: launchedAt,
    });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
    });

    await poll.ticks[0]!();

    const run = await eventually(factoryId, (r) => r.state === 'merged');
    expect(run).toMatchObject({ threadIds: ['t-orphan'], launchStartedAt: null });
    expect(launcher.calls).toHaveLength(0);
  });

  test('a resumed run whose interrupted launch never reached the runner starts it', async () => {
    const factoryId = await seedInFlightRun([]);
    const runs = createFactoryRunsRepository();
    const [seeded] = (await runs.list(factoryId))._unsafeUnwrap();
    await runs.update(seeded!.id, { launchStartedAt: new Date().toISOString() });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: finishedThreads('completed'),
    });

    await poll.ticks[0]!();

    await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(1);
  });

  test('a resumed run does not resend a follow-up that reached the thread before a crash', async () => {
    const factoryId = await seedInFlightRun(['t-impl']);
    const runs = createFactoryRunsRepository();
    const [seeded] = (await runs.list(factoryId))._unsafeUnwrap();
    const sentAt = new Date().toISOString();
    await runs.update(seeded!.id, {
      prUrl: 'https://github.com/o/r/pull/9',
      launchStartedAt: sentAt,
    });
    seedThread(testDb.db, { id: 't-impl', projectId: 'p1', userId: 'alice', status: 'completed' });
    // The fix's follow-up reached the thread; the server crashed before recording it.
    seedMessage(testDb.db, { id: 'm-fix', threadId: 't-impl', role: 'user', timestamp: sentAt });
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const followUps: string[] = [];
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', [], {
        ci: [
          { kind: 'failing', checks: [{ name: 'test', conclusion: 'failure', excerpt: 'x' }] },
          { kind: 'green' },
        ],
      }),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: finishedThreads('completed'),
      followUp: async (_userId, threadId) => {
        followUps.push(threadId);
        return ok(undefined);
      },
    });

    await poll.ticks[0]!();

    const run = await eventually(factoryId, (r) => r.state === 'merged');
    expect(run.threadIds).toEqual(['t-impl', 't-impl']);
    expect(followUps).toEqual([]);
    expect(launcher.calls).toHaveLength(0);
  });

  test('the database refuses a second in-flight run for an issue', async () => {
    const factoryId = await enableFactory();
    const runs = createFactoryRunsRepository();
    (await runs.start({ factoryId, issueNumber: 7 }))._unsafeUnwrap();
    expect((await runs.start({ factoryId, issueNumber: 7 })).isErr()).toBe(true);
  });

  test('a run whose thread no longer exists fails its step', async () => {
    const factoryId = await seedInFlightRun(['gone']);
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
    });

    await poll.ticks[0]!();

    await eventually(factoryId, (r) => r.state === 'failed');
    expect(launcher.calls).toHaveLength(0);
  });

  test('stopping the watcher leaves an in-flight run for the next start', async () => {
    const { factoryId } = await runFlow({}, pendingThreads);
    await eventually(factoryId, (r) => r.state === 'working');
    stopFactoryWatcher();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(run).toMatchObject({ state: 'working', threadIds: ['t-1'] });
  });
});

describe('factory operator controls', () => {
  const issue7 = [{ number: 7, title: 'Fix it', url: 'u/7' }];

  async function watch(
    opts: {
      issues?: FactoryIssue[];
      waitThread?: (id: string, signal: AbortSignal) => Promise<any>;
      checkAccess?: (userId: string, projectId: string) => Promise<boolean>;
      github?: GithubScript;
      proof?: Parameters<typeof startFactoryWatcher>[0]['proof'];
      runsPushedCommits?: (threadId: string) => Promise<boolean>;
      resumeBlockedCi?: (run: FactoryRunView) => Promise<boolean>;
    } = {},
  ) {
    const recorded: Array<{ spec: any; outcome: any }> = [];
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const github = fakeGithub('o/r', opts.issues ?? issue7, opts.github);
    const cleanups: Array<{ userId: string; threadIds: string[] }> = [];
    const mergedOutside: Array<{ userId: string; threadIds: string[] }> = [];
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: opts.waitThread ?? pendingThreads,
      checkAccess: opts.checkAccess,
      cleanupMerged: async (userId, threadIds) => {
        cleanups.push({ userId, threadIds });
      },
      cleanupMergedOutside: async (userId, threadIds) => {
        mergedOutside.push({ userId, threadIds });
      },
      notify: async () => undefined,
      activities: {
        recordServerActivity: async (spec, outcome) => {
          recorded.push({ spec, outcome });
        },
      },
      proof: opts.proof ?? passingProof,
      steps: upToDateSteps,
      runsPushedCommits: opts.runsPushedCommits,
      resumeBlockedCi: opts.resumeBlockedCi,
    });
    return { poll, launcher, github, cleanups, recorded, mergedOutside };
  }

  /** A run that parked a minute ago (its `completedAt` is when it parked). */
  async function seedParkedRun(factoryId: string, threadIds: string[]) {
    const run = await seedRun(factoryId, 'working', threadIds);
    await createFactoryRunsRepository().updateInFlight(run.id, { state: 'waiting_human' });
    const parked = new Date(Date.now() - 60_000).toISOString();
    testDb.sqlite
      .query('UPDATE factory_runs SET completed_at = ? WHERE id = ?')
      .run(parked, run.id);
    return (await createFactoryRunsRepository().get(run.id))._unsafeUnwrap()!;
  }

  async function seedRun(factoryId: string, state: FactoryRunView['state'], threadIds: string[]) {
    return (
      await createFactoryRunsRepository().start({ factoryId, issueNumber: 7, threadIds, state })
    )._unsafeUnwrap();
  }

  /** A run parked waiting for the member with its pull request #9 open, as at a blocked CI. */
  async function seedParkedWithPr(factoryId: string) {
    const run = await seedRun(factoryId, 'waiting_human', ['t-1']);
    await createFactoryRunsRepository().update(run.id, {
      prUrl: 'https://github.com/o/r/pull/9',
      currentStep: 'ci',
      failureReason: 'Checks that need a person, not a code change: 0security - PR Security',
    });
    return run;
  }

  const runById = async (runId: string) =>
    (await createFactoryRunsRepository().get(runId))._unsafeUnwrap()!;

  // Run 5e77aded (issue #195): it waited at a CI check that could not run, a
  // person merged its PR #349, and the run stayed "waiting for you".
  describe('a run waiting on auto-merge whose head moved (task 4.4)', () => {
    /** A run that enabled auto-merge after proving `sha-old`. */
    async function seedAutoMergeRun(factoryId: string) {
      const run = await seedRun(factoryId, 'waiting_human', ['t-1']);
      await createFactoryRunsRepository().update(run.id, {
        prUrl: 'https://github.com/o/r/pull/9',
        currentStep: null,
        regressionProof: { headSha: 'sha-old', verdict: 'pass', ranAt: '2026-11-22T10:00:00Z' },
      });
      return run;
    }

    /** A runner that proves the commit it is asked for, with `verdict`. */
    const provingAs = (verdict: 'pass' | 'fail', asked: string[]) => () => ({
      startProof: async (_threadId: string, body: Record<string, unknown>) => {
        asked.push(String(body.headSha));
        return ok({ proofId: 'p1', state: 'running' });
      },
      pollProof: async () =>
        ok({
          state: 'done',
          result: {
            verdict,
            failureKind: 'test',
            headSha: asked.at(-1),
            finding: verdict === 'fail' ? 'The tests pass on the base commit' : undefined,
          },
        }),
    });

    async function eventuallyRun(runId: string, done: (run: FactoryRunView) => boolean) {
      for (let i = 0; i < 200; i++) {
        const run = await runById(runId);
        if (done(run)) return run;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('the run never reached the expected state');
    }

    test('the new head is proved and its check published; the run keeps waiting', async () => {
      const factoryId = await enableFactory();
      const run = await seedAutoMergeRun(factoryId);
      const asked: string[] = [];
      const { poll, github } = await watch({
        issues: [],
        github: { head: { sha: 'sha-new', autoMerge: true } },
        proof: provingAs('pass', asked),
      });

      await poll.ticks[0]!();
      const reproved = await eventuallyRun(
        run.id,
        (r) =>
          r.regressionProof?.headSha === 'sha-new' && r.regressionProof.checkPublished === true,
      );

      expect(asked).toEqual(['sha-new']);
      expect(reproved).toMatchObject({ state: 'waiting_human', failureReason: null });
      expect(github.checks).toMatchObject([{ headSha: 'sha-new', conclusion: 'success' }]);
    });

    // Openspec factory-change-kinds: the kind is checked on every head.
    const edited = (path: string): PullRequestFile => ({
      path,
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;',
    });
    for (const [what, changed, mode] of [
      ['only tests is proved as tests', [edited('src/a.test.ts')], 'head-only'],
      ['code too is proved as behavior', [edited('src/a.test.ts'), edited('src/a.ts')], undefined],
    ] as const) {
      test(`the new head of a run taken as tests, which changes ${what}`, async () => {
        const factoryId = await enableFactory();
        const run = await seedAutoMergeRun(factoryId);
        await createFactoryRunsRepository().setChangeKind(run.id, {
          kind: 'tests',
          userId: 'alice',
          at: '2026-12-25T00:00:00.000Z',
        });
        const flowFiles = proofReadyFlowFiles();
        const flow = '.funny/workflows/issue-to-merge.yaml';
        flowFiles[flow] = flowFiles[flow]!.replace(
          '    regression_proof:\n',
          '    regression_proof:\n      change_kinds: [tests]\n',
        );
        const modes: unknown[] = [];
        const { poll } = await watch({
          issues: [],
          github: {
            files: flowFiles,
            head: { sha: 'sha-new', autoMerge: true },
            changed: [...changed],
          },
          proof: () => ({
            startProof: async (_threadId: string, body: Record<string, unknown>) => {
              modes.push(body.mode);
              return ok({ proofId: 'p1', state: 'running' });
            },
            pollProof: async () =>
              ok({
                state: 'done',
                result: { verdict: 'pass', headSha: 'sha-new', mode: modes.at(-1) ?? 'regression' },
              }),
          }),
        });
        await poll.ticks[0]!();
        const proved = await eventuallyRun(run.id, (r) => r.regressionProof?.headSha === 'sha-new');
        expect(modes).toEqual([mode]);
        expect(proved.regressionProof?.kind).toBe(mode ? 'tests' : 'behavior');
      });
    }

    test('a new head that only changes tests of a behavior is not proved: a person is asked', async () => {
      const factoryId = await enableFactory();
      const run = await seedAutoMergeRun(factoryId);
      const asked: string[] = [];
      const { poll, github } = await watch({
        issues: [],
        github: {
          head: { sha: 'sha-new', autoMerge: true },
          changed: [edited('src/a.test.ts')],
        },
        proof: provingAs('pass', asked),
      });
      await poll.ticks[0]!();
      const held = await eventuallyRun(run.id, (r) => r.regressionProof?.checkPublished === true);
      expect(asked).toEqual([]);
      expect(held).toMatchObject({
        state: 'waiting_human',
        failureReason: 'only tests changed',
        regressionProof: { headSha: 'sha-new', verdict: 'fail', allowsMerge: false },
      });
      expect(github.checks).toMatchObject([{ headSha: 'sha-new', conclusion: 'failure' }]);
    });

    test('a failing re-proof leaves a failing check and its finding on the run', async () => {
      const factoryId = await enableFactory();
      const run = await seedAutoMergeRun(factoryId);
      const { poll, github } = await watch({
        issues: [],
        github: { head: { sha: 'sha-new', autoMerge: true } },
        proof: provingAs('fail', []),
      });

      await poll.ticks[0]!();
      const failed = await eventuallyRun(run.id, (r) => r.regressionProof?.checkPublished === true);

      expect(failed.failureReason).toContain('Regression proof failed on the new head sha-new');
      expect(failed.failureReason).toContain('The tests pass on the base commit');
      expect(github.checks).toMatchObject([{ headSha: 'sha-new', conclusion: 'failure' }]);
    });

    for (const [why, head] of [
      ['auto-merge is off', { sha: 'sha-new', autoMerge: false }],
      ['the head is still the proved commit', { sha: 'sha-old', autoMerge: true }],
    ] as const) {
      test(`nothing is proved again when ${why}`, async () => {
        const factoryId = await enableFactory();
        await seedAutoMergeRun(factoryId);
        const asked: string[] = [];
        const { poll, github } = await watch({
          issues: [],
          github: { head },
          proof: provingAs('pass', asked),
        });
        await poll.ticks[0]!();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(asked).toEqual([]);
        expect(github.checks).toEqual([]);
      });
    }
  });

  // Security audit: with no review and no proof, nothing on GitHub holds the new head.
  test('a moved head with no proof to hold it has its auto-merge turned off', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human', ['t-1']);
    await createFactoryRunsRepository().update(run.id, {
      prUrl: 'https://github.com/o/r/pull/9',
      currentStep: null,
      risk: { level: 'low', reasons: [], headSha: 'sha-old' },
    });
    const cancelled: number[] = [];
    const { poll } = await watch({
      issues: [],
      github: {
        head: { sha: 'sha-new', autoMerge: true },
        cancelMerge: (number: number) => cancelled.push(number),
      },
    });

    await poll.ticks[0]!();

    expect(cancelled).toEqual([9]);
    expect((await runById(run.id)).failureReason).toContain('auto-merge was turned off');
  });

  test.each([
    ['a failed run', 'failed', 'CI failed'],
    ['a run held for its risk', 'waiting_human', 'high risk'],
  ] as const)("the auto-merge of %s is a person's, and stays on", async (_what, state, reason) => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, state, ['t-1']);
    await createFactoryRunsRepository().update(run.id, {
      prUrl: 'https://github.com/o/r/pull/9',
      currentStep: null,
      failureReason: reason,
      risk: { level: 'low', reasons: [], headSha: 'sha-old' },
    });
    const cancelled: number[] = [];
    const { poll } = await watch({
      issues: [],
      github: {
        head: { sha: 'sha-new', autoMerge: true },
        cancelMerge: (number: number) => cancelled.push(number),
      },
    });

    await poll.ticks[0]!();

    expect(cancelled).toEqual([]);
    expect((await runById(run.id)).failureReason).toBe(reason);
  });

  describe('a re-proof that cannot be trusted or published (review of task 4.4)', () => {
    async function seedAutoMergeRun(factoryId: string) {
      const run = await seedRun(factoryId, 'waiting_human', ['t-1']);
      await createFactoryRunsRepository().update(run.id, {
        prUrl: 'https://github.com/o/r/pull/9',
        currentStep: null,
        regressionProof: { headSha: 'sha-old', verdict: 'pass', ranAt: '2026-11-22T10:00:00Z' },
      });
      return run;
    }

    /** A runner whose verdict names `answered`, whatever it was asked for. */
    const proving = (asked: string[], answered?: string) => () => ({
      startProof: async (_threadId: string, body: Record<string, unknown>) => {
        asked.push(String(body.headSha));
        return ok({ proofId: 'p1', state: 'running' });
      },
      pollProof: async () =>
        ok({ state: 'done', result: { verdict: 'skipped', headSha: answered ?? asked.at(-1) } }),
    });

    const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

    test('an issue that cannot be read publishes nothing: its labels must not exempt the test', async () => {
      const factoryId = await enableFactory();
      const run = await seedAutoMergeRun(factoryId);
      const asked: string[] = [];
      const { poll, github } = await watch({
        issues: [],
        github: { head: { sha: 'sha-new', autoMerge: true }, issuesUnreadable: true },
        proof: proving(asked),
      });

      await poll.ticks[0]!();
      await settle();

      expect(asked).toEqual([]);
      expect(github.checks).toEqual([]);
      expect((await runById(run.id)).regressionProof?.headSha).toBe('sha-old');
    });

    test('a verdict of another commit than the one asked for is not recorded or published', async () => {
      const factoryId = await enableFactory();
      const run = await seedAutoMergeRun(factoryId);
      const asked: string[] = [];
      const { poll, github } = await watch({
        issues: [],
        github: { head: { sha: 'sha-new', autoMerge: true } },
        proof: proving(asked, 'sha-other'),
      });

      await poll.ticks[0]!();
      await settle();

      expect(asked).toEqual(['sha-new']);
      expect(github.checks).toEqual([]);
      expect((await runById(run.id)).regressionProof?.headSha).toBe('sha-old');
    });

    for (const [where, inSandbox, fetchHead] of [
      ['on a host runner is not fetched', undefined, false],
      ['in a sandbox is fetched', async () => true, true],
    ] as const) {
      test(`a head pushed from elsewhere ${where}`, async () => {
        const factoryId = await enableFactory();
        await seedAutoMergeRun(factoryId);
        const bodies: Array<Record<string, unknown>> = [];
        const { poll } = await watch({
          issues: [],
          github: { head: { sha: 'sha-new', autoMerge: true } },
          runsPushedCommits: inSandbox,
          proof: () => ({
            startProof: async (_threadId: string, body: Record<string, unknown>) => {
              bodies.push(body);
              return ok({ proofId: 'p1', state: 'running' });
            },
            pollProof: async () =>
              ok({ state: 'done', result: { verdict: 'skipped', headSha: 'sha-new' } }),
          }),
        });

        await poll.ticks[0]!();
        await settle();
        expect(bodies).toMatchObject([{ headSha: 'sha-new', fetchHead }]);
      });
    }

    test('a check that could not be published is published on a later tick, without proving again', async () => {
      const factoryId = await enableFactory();
      const run = await seedAutoMergeRun(factoryId);
      const asked: string[] = [];
      const { poll, github } = await watch({
        issues: [],
        github: { head: { sha: 'sha-new', autoMerge: true }, publishFailures: 1 },
        proof: proving(asked),
      });

      await poll.ticks[0]!();
      await settle();
      expect(github.checks).toEqual([]);
      // factory-merge-gate D5: the proof of a parked run says whether it lets its
      // commit merge (a skip, where the issue needs a test: it does not).
      expect((await runById(run.id)).regressionProof).toMatchObject({
        headSha: 'sha-new',
        checkPublished: false,
        allowsMerge: false,
      });

      await poll.ticks[0]!();
      await settle();
      expect(asked).toEqual(['sha-new']);
      expect(github.checks).toMatchObject([{ headSha: 'sha-new' }]);
      expect((await runById(run.id)).regressionProof?.checkPublished).toBe(true);
    });
  });

  test('a parked run whose pull request a person merged is closed as merged', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedWithPr(factoryId);
    const { poll, cleanups } = await watch({ issues: [], github: { prStates: { 9: 'merged' } } });

    await poll.ticks[0]!();

    expect(await runById(run.id)).toMatchObject({
      state: 'merged',
      currentStep: null,
      failureReason: null,
    });
    // Merged outside the flow: its worktree is cleaned up all the same.
    expect(cleanups).toEqual([{ userId: 'alice', threadIds: ['t-1'] }]);
  });

  // Issues #489-#492 (2026-11-25): each issue's later run merged, and the
  // stopped run's pull request stayed open until a person closed it.
  test("a merged run closes its issue's stopped runs' pull requests, unless pushed to", async () => {
    const factoryId = await enableFactory();
    const repo = createFactoryRunsRepository();
    const stopped = await seedRun(factoryId, 'stopped', ['t-0']);
    await repo.update(stopped.id, {
      prUrl: 'https://github.com/o/r/pull/5',
      regressionProof: { headSha: 'sha-head', verdict: 'pass', ranAt: '2026-11-22T10:00:00Z' },
    });
    // Its head is not a commit the factory recorded: somebody pushed to it.
    const pushedTo = await seedRun(factoryId, 'failed', ['t-2']);
    await repo.update(pushedTo.id, {
      prUrl: 'https://github.com/o/r/pull/6',
      regressionProof: { headSha: 'sha-old', verdict: 'pass', ranAt: '2026-11-22T10:00:00Z' },
    });
    const run = await seedParkedWithPr(factoryId);
    const { poll, github } = await watch({ issues: [], github: { prStates: { 9: 'merged' } } });

    await poll.ticks[0]!();

    expect((await runById(run.id)).state).toBe('merged');
    expect(github.closedReplaced).toEqual([
      { number: 5, by: { issueNumber: 7, prNumber: 9 }, origin: 'system' },
    ]);
    // The superseded run itself does not change.
    expect((await runById(stopped.id)).state).toBe('stopped');
  });

  // Openspec worktree-setup-queue, D11: a stopped or on-hold run is not closed
  // by its pull request, but its worktree is removed once a person merged it.
  describe('worktrees of runs merged outside the factory', () => {
    async function endedWithWorktree(factoryId: string, state: 'stopped' | 'on_hold', pr: number) {
      const threadId = `t-${state}`;
      seedThread(testDb.db, {
        id: threadId,
        projectId: 'p1',
        userId: 'alice',
        mode: 'worktree',
        worktreePath: `/wt/${threadId}`,
      });
      const run = await seedRun(factoryId, state, [threadId]);
      await createFactoryRunsRepository().update(run.id, {
        prUrl: `https://github.com/o/r/pull/${pr}`,
      });
      return run;
    }

    test('a stopped and an on-hold run merged by a person lose their worktrees, not their state', async () => {
      const factoryId = await enableFactory();
      const stopped = await endedWithWorktree(factoryId, 'stopped', 21);
      const held = await endedWithWorktree(factoryId, 'on_hold', 22);
      const { poll, mergedOutside } = await watch({
        issues: [],
        github: { prStates: { 21: 'merged', 22: 'merged' } },
      });

      await poll.ticks[0]!();

      expect(mergedOutside).toEqual(
        expect.arrayContaining([
          { userId: 'alice', threadIds: ['t-stopped'] },
          { userId: 'alice', threadIds: ['t-on_hold'] },
        ]),
      );
      expect((await runById(stopped.id)).state).toBe('stopped');
      expect((await runById(held.id)).state).toBe('on_hold');
    });

    test('an open or closed pull request leaves the worktree', async () => {
      const factoryId = await enableFactory();
      await endedWithWorktree(factoryId, 'stopped', 23);
      const { poll, mergedOutside } = await watch({
        issues: [],
        github: { prStates: { 23: 'closed' } },
      });
      await poll.ticks[0]!();
      expect(mergedOutside).toEqual([]);
    });

    test('a run whose worktrees are gone is not looked at', async () => {
      const factoryId = await enableFactory();
      const run = await seedRun(factoryId, 'stopped', ['t-gone']);
      seedThread(testDb.db, { id: 't-gone', projectId: 'p1', userId: 'alice' });
      await createFactoryRunsRepository().update(run.id, {
        prUrl: 'https://github.com/o/r/pull/24',
      });
      const { poll, mergedOutside } = await watch({
        issues: [],
        github: { prStates: { 24: 'merged' } },
      });
      await poll.ticks[0]!();
      expect(mergedOutside).toEqual([]);
    });
  });

  test('a parked run whose pull request was closed without a merge is stopped, saying so', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedWithPr(factoryId);
    const { poll, cleanups } = await watch({ issues: [], github: { prStates: { 9: 'closed' } } });

    await poll.ticks[0]!();

    const closed = await runById(run.id);
    expect(closed.state).toBe('stopped');
    // Not merged: the work exists only on its branch, so the worktree stays.
    expect(cleanups).toEqual([]);
    expect(closed.failureReason).toContain('closed without a merge');
  });

  // 2026-12-16: read one by one every minute, two dozen parked runs spent the
  // installation's 5,000 GitHub calls an hour, and every other call of the
  // factory was refused with a 403.
  test('the pull requests of all parked runs are read in one request per tick', async () => {
    const factoryId = await enableFactory();
    const merged = await seedParkedWithPr(factoryId);
    const open = (
      await createFactoryRunsRepository().start({
        factoryId,
        issueNumber: 8,
        threadIds: ['t-2'],
        state: 'waiting_human',
      })
    )._unsafeUnwrap();
    await createFactoryRunsRepository().update(open.id, {
      prUrl: 'https://github.com/o/r/pull/12',
      currentStep: 'ci',
    });
    const { poll, github } = await watch({
      issues: [],
      github: { batchPullReads: true, prStates: { 9: 'merged' } },
    });

    await poll.ticks[0]!();

    expect(github.pullReads).toEqual([[9, 12]]);
    expect((await runById(merged.id)).state).toBe('merged');
    expect((await runById(open.id)).state).toBe('waiting_human');
  });

  // 2026-12-16: read one by one every minute, each failing check's job, log and
  // annotations of a dozen runs an Actions budget had parked spent about 75 of
  // the installation's GitHub calls a minute.
  test('the checks of all runs a GitHub limit blocked are read in one request per tick', async () => {
    const factoryId = await enableFactory();
    const blockedAt = (sha: string) =>
      `wait_ci[ci] failed: ${CI_BLOCKED_REASON}: lint (GitHub Actions budget exhausted, https://github.com/o/r/actions/runs/1/job/1)\n\n${CI_COMMIT_CHECKED} ${sha}`;
    const head = '10af8c80c2ac4df6a5857b0cd4a9c59ea8cb99e8';
    const repository = createFactoryRunsRepository();
    for (const [issueNumber, pr] of [
      [7, 9],
      [8, 12],
    ] as const) {
      const run = (
        await repository.start({
          factoryId,
          issueNumber,
          threadIds: [`t-${pr}`],
          state: 'waiting_human',
        })
      )._unsafeUnwrap();
      await repository.update(run.id, {
        prUrl: `https://github.com/o/r/pull/${pr}`,
        currentStep: 'ci',
        failureReason: blockedAt(head),
      });
    }
    const { poll, github } = await watch({
      issues: [],
      github: { batchPullReads: true, head: { sha: head, autoMerge: false } },
    });

    await poll.ticks[0]!();

    expect(github.ciReads).toEqual([[9, 12]]);
  });

  // Issue #823: one limit on the owner's account blocked 14 runs, and the
  // factory kept starting issues whose checks could not run either.
  describe('the queue while GitHub does not run the CI', () => {
    const HEAD = '10af8c80c2ac4df6a5857b0cd4a9c59ea8cb99e8';
    const check = (name: string, cause?: 'actions-budget') => ({
      name,
      conclusion: 'failure',
      excerpt: '',
      url: 'https://github.com/o/r/actions/runs/1/job/1',
      cause,
    });
    const stillBlocked: CiState = {
      kind: 'blocked',
      checks: [check('lint', 'actions-budget')],
      sha: HEAD,
    };
    const blockedBy = (what: string) =>
      `wait_ci[ci] failed: ${CI_BLOCKED_REASON}: ${what}\n\n${CI_COMMIT_CHECKED} ${HEAD}`;
    const BUDGET = 'lint (GitHub Actions budget exhausted, https://github.com/o/r/actions/runs/1)';
    const issue8 = { number: 8, title: 'Next', url: 'u/8' };
    const ciLimitWait: FactoryWaitReason = {
      kind: 'ci-limit',
      blockers: [],
      detail: 'actions-budget',
    };

    /** Issue 7's run parked at its CI by `reason`, issue 8 labelled, and the first tick done. */
    async function paused(
      opts: {
        reason?: string;
        script?: GithubScript;
        maxConcurrent?: number;
        resume?: (run: FactoryRunView) => Promise<boolean>;
        before?: (factoryId: string) => Promise<void>;
        beforeTick?: (parked: FactoryRunView) => unknown;
      } = {},
    ) {
      const factoryId = await enableFactory({ maxConcurrent: opts.maxConcurrent ?? 2 });
      const parked = await seedParkedWithPr(factoryId);
      await createFactoryRunsRepository().update(parked.id, {
        failureReason: opts.reason ?? blockedBy(BUDGET),
      });
      await opts.before?.(factoryId);
      opts.beforeTick?.(parked);
      const script: GithubScript = {
        batchPullReads: true,
        head: { sha: HEAD, autoMerge: false },
        blockedCi: stillBlocked,
        ...opts.script,
      };
      const start = () => watch({ issues: [issue8], github: script, resumeBlockedCi: opts.resume });
      const watched = await start();
      const tick = () => watched.poll.ticks[0]!();
      await tick();
      const queued = async () =>
        (await createFactoryRunsRepository().list(factoryId))
          ._unsafeUnwrap()
          .find((run) => run.issueNumber === 8)!;
      const started = () =>
        watched.launcher.calls.filter(isImplementerLaunch).map((call) => call.body.title);
      const blockedReason = async () =>
        (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()!.blockedReason;
      return { factoryId, parked, script, start, tick, queued, started, blockedReason, ...watched };
    }

    const startsIssue8 = ['[Factory] #8 Next'];

    test('a queued run waits, the factory says why once, and nothing more is read', async () => {
      const { queued, started, blockedReason, github, parked } = await paused();

      expect(started()).toEqual([]);
      expect(await queued()).toMatchObject({ state: 'requested', waitReason: ciLimitWait });
      const said = await blockedReason();
      expect(said).toContain("GitHub is not running this repository's CI");
      expect(said).toContain('raise the Actions budget');
      expect(said).toContain('goes on by itself');
      expect((await runById(parked.id)).state).toBe('waiting_human');
      // One batch read each, however many runs are parked.
      expect(github.pullReads).toEqual([[9]]);
      expect(github.ciReads).toEqual([[9]]);
    });

    test('checks with a verdict resume the parked run and start the queued one', async () => {
      const resumed: string[] = [];
      const { script, tick, queued, started, blockedReason, parked } = await paused({
        resume: async (run) => {
          resumed.push(run.id);
          const back = await createFactoryRunsRepository().reopen(run, run.threadIds, {
            keepJournal: true,
          });
          return back._unsafeUnwrap() !== 'not-reopenable';
        },
      });
      expect(started()).toEqual([]);

      script.blockedCi = { kind: 'green' };
      await tick();

      expect(resumed).toEqual([parked.id]);
      expect(started()).toEqual(startsIssue8);
      expect((await queued()).waitReason).toBeNull();
      expect(await blockedReason()).toBeNull();
    });

    test('checks with a verdict end the pause even when the run could not be resumed', async () => {
      const { script, tick, started } = await paused({ resume: async () => false });
      expect(started()).toEqual([]);
      script.blockedCi = { kind: 'green' };
      await tick();
      expect(started()).toEqual(startsIssue8);
    });

    test('stopping the only blocked run ends the pause', async () => {
      const { tick, started, blockedReason, parked } = await paused();
      expect(started()).toEqual([]);
      (await createFactoryRunsRepository().stopMany([parked.id]))._unsafeUnwrap();
      await tick();
      expect(started()).toEqual(startsIssue8);
      expect(await blockedReason()).toBeNull();
    });

    test.each(['closed', 'merged'] as const)(
      'a %s pull request of the only blocked run ends the pause',
      async (state) => {
        const { script, tick, started } = await paused();
        expect(started()).toEqual([]);
        script.prStates = { 9: state };
        await tick();
        expect(started()).toEqual(startsIssue8);
      },
    );

    test('taking the only blocked run over ends the pause', async () => {
      const { tick, started, parked } = await paused();
      expect(started()).toEqual([]);
      (await createFactoryRunsRepository().reopen(parked, ['t-1']))._unsafeUnwrap();
      await tick();
      expect(started()).toEqual(startsIssue8);
    });

    const HOUR = 60 * 60 * 1000;
    /** Make the parked run look parked `ms` ago. */
    const parkedAgo = (runId: string, ms: number) =>
      testDb.sqlite
        .query('UPDATE factory_runs SET completed_at = ? WHERE id = ?')
        .run(new Date(Date.now() - ms).toISOString(), runId);

    // The old results stay blocked after the limit is lifted: only new work can tell.
    test.each([
      ['refused by GitHub', 'forbidden'],
      ['with no workflow run to ask', 0],
    ] as const)('a re-run %s holds the queue for two hours, and says so', async (_why, rerun) => {
      const { tick, started, blockedReason, parked } = await paused({
        script: { rerun },
        beforeTick: (run) => parkedAgo(run.id, HOUR),
      });
      expect(started()).toEqual([]);
      const said = await blockedReason();
      expect(said).toContain('could not re-run the blocked checks');
      expect(said).toContain('retry the parked run');

      parkedAgo(parked.id, 2 * HOUR + 60_000);
      await tick();

      expect(started()).toEqual(startsIssue8);
      expect(await blockedReason()).toBeNull();
      expect((await runById(parked.id)).state).toBe('waiting_human');
    });

    test.each([1, 'transient'] as const)(
      'a re-run answered %s holds the queue however long the limit lasts',
      async (rerun) => {
        const { started, blockedReason } = await paused({
          script: { rerun },
          beforeTick: (run) => parkedAgo(run.id, 24 * HOUR),
        });
        expect(started()).toEqual([]);
        expect(await blockedReason()).toContain('goes on by itself once the checks run again');
      },
    );

    test('no schedule trigger fires during the pause; it does once it ends', async () => {
      const { script, tick, factoryId } = await paused({
        before: async (id) => {
          // Saved a minute ago: its occurrence has come.
          const triggers = createFactoryTriggersRepository({
            newId: () => 'trigger-1',
            now: () => new Date(Date.now() - 61_000),
          });
          const trigger = {
            factoryId: id,
            name: 'nightly',
            schedule: '* * * * *',
            flowName: 'issue-to-merge',
            inputs: {},
            enabled: true,
          };
          (await triggers.save(trigger))._unsafeUnwrap();
        },
      });
      const scheduled = async () =>
        (await createFactoryRunsRepository().list(factoryId))
          ._unsafeUnwrap()
          .filter((run) => run.source === 'schedule').length;
      expect(await scheduled()).toBe(0);

      script.blockedCi = { kind: 'green' };
      await tick();
      expect(await scheduled()).toBe(1);
    });

    test('a pull request pushed since the block does not hold the queue', async () => {
      const { started } = await paused({
        script: { head: { sha: 'f'.repeat(40), autoMerge: false } },
      });
      expect(started()).toEqual(startsIssue8);
    });

    test('a run with a check no limit explains does not hold the queue', async () => {
      const { started } = await paused({
        reason: blockedBy(`${BUDGET}; deploy (error: service down)`),
        script: {
          blockedCi: {
            kind: 'blocked',
            checks: [check('lint', 'actions-budget'), check('deploy')],
            sha: HEAD,
          },
        },
      });
      expect(started()).toEqual(startsIssue8);
    });

    test.each(['deploy (error: service down)', 'preview (action_required)'])(
      'a run parked by %s does not hold other issues',
      async (what) => {
        const { started, blockedReason } = await paused({ reason: blockedBy(what) });
        expect(started()).toEqual(startsIssue8);
        expect(await blockedReason()).toBeNull();
      },
    );

    test.each([
      ['pull requests', { pullStatesUnread: true }],
      ['checks', { blockedCi: 'unread' }],
    ] as Array<[string, GithubScript]>)(
      'while GitHub does not answer for the %s, the pause stays as it was',
      async (_what, unread) => {
        const held = await paused();
        Object.assign(held.script, unread);
        await held.tick();
        expect(held.started()).toEqual([]);
        expect((await held.queued()).waitReason).toEqual(ciLimitWait);
        // It still ends with its last run, which needs no answer from GitHub.
        (await createFactoryRunsRepository().stopMany([held.parked.id]))._unsafeUnwrap();
        await held.tick();
        expect(held.started()).toEqual(startsIssue8);
      },
    );

    test('a GitHub that never answered starts no pause', async () => {
      const { started } = await paused({ script: { pullStatesUnread: true } });
      expect(started()).toEqual(startsIssue8);
    });

    test('a restart while GitHub does not answer keeps the pause', async () => {
      const { script, start, queued } = await paused();
      stopFactoryWatcher();
      script.pullStatesUnread = true;
      const again = await start();
      await again.poll.ticks[0]!();
      expect(again.launcher.calls.filter(isImplementerLaunch)).toEqual([]);
      expect((await queued()).waitReason).toEqual(ciLimitWait);
    });

    test('a full factory says the wait too, and takes it back when the pause ends', async () => {
      const { script, tick, queued, started } = await paused({
        maxConcurrent: 1,
        before: async (factoryId) => {
          await createFactoryRunsRepository().start({
            factoryId,
            issueNumber: 6,
            threadIds: ['t-6'],
            state: 'working',
          });
        },
      });
      expect((await queued()).waitReason).toEqual(ciLimitWait);

      script.blockedCi = { kind: 'green' };
      await tick();
      expect(started()).toEqual([]);
      expect(await queued()).toMatchObject({ state: 'requested', waitReason: null });
    });

    test("the enabler's account limit is what the factory says first", async () => {
      const { blockedReason, queued } = await paused({
        before: async () => {
          await createAccountPausesRepository().noteLimit(
            { userId: 'alice', provider: 'claude' },
            { resetsAt: null, window: null },
          );
        },
      });
      expect(await blockedReason()).toContain('account usage limit');
      expect((await queued()).waitReason?.kind).toBe('account-limit');
    });

    test("an incident on the factory's own base is what the factory says first", async () => {
      const { blockedReason } = await paused({
        script: { baseCi: { kind: 'failing', checks: [], sha: 'base-sha' } },
        before: async (factoryId) => {
          const runs = createFactoryRunsRepository();
          const merged = (
            await runs.start({ factoryId, issueNumber: 5, threadIds: ['t-5'], state: 'merging' })
          )._unsafeUnwrap();
          await runs.update(merged.id, { prUrl: 'https://github.com/o/r/pull/5' });
          (await runs.updateInFlight(merged.id, { state: 'merged' }))._unsafeUnwrap();
        },
      });
      expect(await blockedReason()).toContain('Incident: the base branch main of o/r is red');
    });
  });

  test('a parked run whose pull request is still open keeps waiting for the member', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedWithPr(factoryId);
    const { poll } = await watch({ issues: [] });

    await poll.ticks[0]!();

    expect((await runById(run.id)).state).toBe('waiting_human');
  });

  test('closing a parked run is a compare-and-set: a run retried meanwhile is left alone', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'queued', []);
    const repo = createFactoryRunsRepository();

    expect((await repo.closeParked(run.id, 'merged'))._unsafeUnwrap()).toBe(false);
    expect((await runById(run.id)).state).toBe('queued');
  });

  /** Make a parked run look parked `days` ago. */
  const parkedDaysAgo = (runId: string, days: number) =>
    testDb.sqlite
      .query('UPDATE factory_runs SET completed_at = ? WHERE id = ?')
      .run(new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(), runId);

  // A custom flow without a `create_pr` step never records the pull request
  // its agent opened, so the run could only be found by its branch.
  test('a parked run with no recorded pull request is closed by the one on its branch', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-1']);
    const { poll, github } = await watch({
      issues: [],
      github: {
        branchPrs: {
          [factoryRunBranch(run)]: { number: 12, url: 'https://github.com/o/r/pull/12' },
        },
        prStates: { 12: 'merged' },
      },
    });

    await poll.ticks[0]!();

    expect(github.prLookups).toEqual([{ branch: factoryRunBranch(run), state: 'all' }]);
    expect(await runById(run.id)).toMatchObject({
      state: 'merged',
      prUrl: 'https://github.com/o/r/pull/12',
    });
  });

  test('a pull request found open on the branch is recorded and the run keeps waiting', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-1']);
    const { poll, github } = await watch({
      issues: [],
      github: {
        branchPrs: {
          [factoryRunBranch(run)]: { number: 12, url: 'https://github.com/o/r/pull/12' },
        },
      },
    });

    await poll.ticks[0]!();
    await poll.ticks[0]!();

    expect(await runById(run.id)).toMatchObject({
      state: 'waiting_human',
      prUrl: 'https://github.com/o/r/pull/12',
    });
    // Recorded on the first tick: the second reads it instead of searching again.
    expect(github.prLookups).toHaveLength(1);
  });

  test('a parked run with no pull request on its branch keeps waiting', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-1']);
    const { poll } = await watch({ issues: [] });

    await poll.ticks[0]!();

    expect(await runById(run.id)).toMatchObject({ state: 'waiting_human', prUrl: null });
  });

  test('an old parked run with no recorded pull request is not looked up again', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-1']);
    parkedDaysAgo(run.id, 15);
    const { poll, github } = await watch({ issues: [] });

    await poll.ticks[0]!();

    expect(github.prLookups).toEqual([]);
  });

  test('a paused factory still closes a parked run whose pull request a person merged', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedWithPr(factoryId);
    await createFactorySettingsService().save('alice', 'p1', { enabled: false });
    const { poll } = await watch({ issues: [], github: { prStates: { 9: 'merged' } } });

    expect(scheduledFactoryCount()).toBe(1);
    await poll.ticks[0]!();

    expect((await runById(run.id)).state).toBe('merged');
    // Nothing left to close: the paused factory stops polling.
    await poll.ticks[0]!();
    expect(scheduledFactoryCount()).toBe(0);
  });

  test('a paused factory whose parked runs cannot close any more is not polled', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-1']);
    parkedDaysAgo(run.id, 15);
    await createFactorySettingsService().save('alice', 'p1', { enabled: false });
    await watch({ issues: [] });

    expect(scheduledFactoryCount()).toBe(0);
  });

  test('a paused factory finishes its run in flight but admits no new issue', async () => {
    const factoryId = await enableFactory();
    await createFactorySettingsService().save('alice', 'p1', { enabled: false });
    seedThread(testDb.db, { id: 't-done', projectId: 'p1', userId: 'alice', status: 'completed' });
    await seedRun(factoryId, 'working', ['t-done']);
    const { poll, launcher } = await watch({
      issues: [{ number: 8, title: 'New', url: 'u/8' }],
      waitThread: finishedThreads('completed'),
    });

    expect(scheduledFactoryCount()).toBe(1);
    await poll.ticks[0]!();

    await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(0);
  });

  test('a paused factory with nothing in flight is not polled', async () => {
    await enableFactory();
    await createFactorySettingsService().save('alice', 'p1', { enabled: false });
    await watch();
    expect(scheduledFactoryCount()).toBe(0);
  });

  test("losing the enabler's access stops their open runs too", async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human', ['t-1']);
    const { poll, recorded } = await watch({ checkAccess: async () => false });

    await poll.ticks[0]!();

    const [after] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(after).toMatchObject({ id: run.id, state: 'stopped' });
    // The enabler sees why the factory went off (track-funny-actions).
    expect(recorded.map((r) => r.spec)).toContainEqual(
      expect.objectContaining({ kind: 'factory.disabled', userId: 'alice', origin: 'system' }),
    );
  });

  test('a factory whose enabler keeps access records no factory.disabled', async () => {
    await enableFactory();
    const { poll, recorded } = await watch({ checkAccess: async () => true });
    await poll.ticks[0]!();
    expect(recorded.some((r) => r.spec.kind === 'factory.disabled')).toBe(false);
  });

  test('stopping a run ends it and its flow does not go on', async () => {
    const factoryId = await enableFactory();
    const { poll, launcher, github } = await watch();
    await poll.ticks[0]!();
    const running = await eventually(factoryId, (r) => r.state === 'working');

    const stopped = await createFactoryRunControl().stop('alice', factoryId, running.id);

    expect(stopped._unsafeUnwrap().state).toBe('stopped');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [after] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(after!.state).toBe('stopped');
    expect(launcher.calls).toHaveLength(1);
    // Found in the E2E: the label stayed on, and automatic mode took the issue again.
    expect(github.relabels).toContainEqual({ issue: 7, remove: 'ready-for-agent' });
    await poll.ticks[0]!();
    expect(launcher.calls).toHaveLength(1);
    // Stopping twice is refused: the run already ended.
    const again = await createFactoryRunControl().stop('alice', factoryId, running.id);
    expect(again.isErr() && again.error.kind).toBe('conflict');
  });

  test('putting a run on hold swaps its label for on-hold, and releasing it swaps them back', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed', []);
    const { poll, launcher, github } = await watch();
    const control = createFactoryRunControl();

    const held = await control.hold('alice', factoryId, run.id, 'blocked by an upstream bug');
    expect(held._unsafeUnwrap()).toMatchObject({
      state: 'on_hold',
      hold: { reason: 'blocked by an upstream bug', userId: 'alice', from: 'failed' },
    });
    expect(github.relabels).toContainEqual({ issue: 7, remove: 'ready-for-agent', add: 'on-hold' });
    // Nothing takes the issue while the run is on hold.
    await poll.ticks[0]!();
    expect(launcher.calls).toHaveLength(0);
    expect((await runById(run.id)).state).toBe('on_hold');

    const released = await control.release(factoryId, run.id);
    expect(released.isOk()).toBe(true);
    expect(github.relabels).toContainEqual({ issue: 7, remove: 'on-hold', add: 'ready-for-agent' });
    expect((await runById(run.id)).state).not.toBe('on_hold');
  });

  test('a run in flight is not put on hold, and only a run on hold is released', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'working', []);
    const control = createFactoryRunControl();
    const held = await control.hold('alice', factoryId, run.id, 'why');
    expect(held.isErr() && held.error.kind).toBe('conflict');
    const released = await control.release(factoryId, run.id);
    expect(released.isErr() && released.error.kind).toBe('conflict');
    expect((await runById(run.id)).state).toBe('working');
  });

  test('a run of another factory cannot be controlled', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed', []);
    const control = createFactoryRunControl();
    const stop = await control.stop('alice', 'other-factory', run.id);
    expect(stop.isErr() && stop.error.kind).toBe('not-found');
    const retry = await control.retry('other-factory', run.id);
    expect(retry.isErr() && retry.error.kind).toBe('not-found');
  });

  test('retrying a run whose agent failed starts the agent again', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-bad', projectId: 'p1', userId: 'alice', status: 'failed' });
    const run = await seedRun(factoryId, 'failed', ['t-bad']);
    const { launcher } = await watch({ issues: [], waitThread: finishedThreads('completed') });

    await createFactoryRunsRepository().update(run.id, { failureReason: 'The agent failed.' });

    const retried = await createFactoryRunControl().retry(factoryId, run.id);

    // A retried run no longer says it failed.
    expect(retried._unsafeUnwrap()).toMatchObject({
      state: 'queued',
      threadIds: [],
      failureReason: null,
    });
    await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(1);
  });

  test('approving a held high-risk merge records the approved commit and retries the run', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-ok', projectId: 'p1', userId: 'alice', status: 'completed' });
    const run = await seedRun(factoryId, 'waiting_human', ['t-ok']);
    await createFactoryRunsRepository().update(run.id, {
      failureReason: 'high risk',
      risk: {
        headSha: 'c2b585c51b2e',
        level: 'high',
        reasons: ['touches a sensitive path: packages/server/src/db/migrate.ts (**/migrate.ts)'],
        changedLines: 10,
        paths: ['packages/server/src/db/migrate.ts'],
      },
    });

    // Naming another commit than the held one approves nothing.
    const stale = await createFactoryRunControl().approveMerge(
      'alice',
      factoryId,
      run.id,
      'd'.repeat(12),
    );
    expect(stale.isErr() && stale.error.kind).toBe('conflict');
    const untouched = (await createFactoryRunsRepository().get(run.id))._unsafeUnwrap();
    expect(untouched).toMatchObject({ state: 'waiting_human', mergeApproval: null });

    const approved = await createFactoryRunControl().approveMerge(
      'alice',
      factoryId,
      run.id,
      'c2b585c51b2e',
    );

    const { run: after, sha } = approved._unsafeUnwrap();
    expect(sha).toBe('c2b585c51b2e');
    expect(after).toMatchObject({ state: 'queued', failureReason: null, threadIds: ['t-ok'] });
    expect(after.mergeApproval).toMatchObject({ sha: 'c2b585c51b2e', userId: 'alice' });
  });

  test('an approval moves to a base merge of the approved commit, and only from that commit', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human', []);
    const runs = createFactoryRunsRepository();
    await runs.update(run.id, { failureReason: 'high risk' });
    await runs.approveMerge(run.id, { sha: 'a'.repeat(40), userId: 'alice', at: 'now' });

    // From another commit: nothing moves.
    expect(
      (await runs.carryMergeApproval(run.id, 'c'.repeat(40), 'm'.repeat(40)))._unsafeUnwrap(),
    ).toBe(false);
    expect(
      (await runs.carryMergeApproval(run.id, 'a'.repeat(40), 'm'.repeat(40)))._unsafeUnwrap(),
    ).toBe(true);
    // Carried again, it still names the commit the member approved.
    expect(
      (await runs.carryMergeApproval(run.id, 'm'.repeat(40), 'n'.repeat(40)))._unsafeUnwrap(),
    ).toBe(true);
    const after = (await runs.get(run.id))._unsafeUnwrap();
    expect(after?.mergeApproval).toMatchObject({
      sha: 'n'.repeat(40),
      userId: 'alice',
      at: 'now',
      carriedFrom: 'a'.repeat(40),
      // Each move is kept, so a person can read what merged on a moved approval.
      moves: [
        { to: 'm'.repeat(40), kind: 'same', lines: 0, files: [] },
        { to: 'n'.repeat(40), kind: 'same', lines: 0, files: [] },
      ],
    });
  });

  // openspec factory-merge-fewer-bounces, D2 and D3.
  test('a gap is kept on the approval it is about, and neither a move nor a new approval carries it', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human', []);
    const runs = createFactoryRunsRepository();
    await runs.update(run.id, { failureReason: 'high risk' });
    await runs.approveMerge(run.id, { sha: 'a'.repeat(40), userId: 'alice', at: 'now' });
    const gap = {
      to: 'b'.repeat(40),
      at: 'later',
      lines: 8,
      files: ['src/new.ts'],
      moreFiles: 0,
      newFiles: ['src/new.ts'],
      newRiskKeys: [],
      reason: 'the change now touches src/new.ts, which the approved commit did not',
    };

    // About another approval: nothing is written.
    expect((await runs.noteApprovalGap(run.id, 'c'.repeat(40), gap))._unsafeUnwrap()).toBe(false);
    expect((await runs.noteApprovalGap(run.id, 'a'.repeat(40), gap))._unsafeUnwrap()).toBe(true);
    const held = (await runs.get(run.id))._unsafeUnwrap();
    expect(held?.mergeApproval).toMatchObject({ sha: 'a'.repeat(40), gap });
    expect(approvalGapFor(held?.mergeApproval, 'b'.repeat(40))).toMatchObject({
      approvedSha: 'a'.repeat(40),
      approvedBy: 'alice',
      lines: 8,
    });
    // A gap of a head the run has left says nothing about another one.
    expect(approvalGapFor(held?.mergeApproval, 'd'.repeat(40))).toBeNull();

    // The member approves the held commit: that is the commit later changes are compared with.
    await runs.approveMerge(run.id, { sha: 'b'.repeat(40), userId: 'alice', at: 'now' });
    const approved = (await runs.get(run.id))._unsafeUnwrap();
    expect(approved?.mergeApproval).toEqual({ sha: 'b'.repeat(40), userId: 'alice', at: 'now' });

    // An approval that then moves covers the commit it moved to: no gap goes with it.
    await runs.noteApprovalGap(run.id, 'b'.repeat(40), { ...gap, to: 'e'.repeat(40) });
    await runs.carryMergeApproval(run.id, 'b'.repeat(40), 'f'.repeat(40));
    const moved = (await runs.get(run.id))._unsafeUnwrap();
    expect(moved?.mergeApproval?.sha).toBe('f'.repeat(40));
    expect(moved?.mergeApproval?.gap).toBeUndefined();
  });

  // openspec factory-approval-survives-integration, D5.
  test('a move for an adjustment records its size and files, and a newer approval is not overwritten', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human', []);
    const runs = createFactoryRunsRepository();
    await runs.update(run.id, { failureReason: 'high risk' });
    await runs.approveMerge(run.id, { sha: 'a'.repeat(40), userId: 'alice', at: 'now' });
    const files = Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`);

    expect(
      (
        await runs.carryMergeApproval(run.id, 'a'.repeat(40), 'b'.repeat(40), {
          kind: 'adjustment',
          lines: 7,
          files,
        })
      )._unsafeUnwrap(),
    ).toBe(true);
    const moved = (await runs.get(run.id))._unsafeUnwrap()?.mergeApproval;
    expect(moved).toMatchObject({ sha: 'b'.repeat(40), carriedFrom: 'a'.repeat(40) });
    expect(moved?.moves).toMatchObject([{ to: 'b'.repeat(40), kind: 'adjustment', lines: 7 }]);
    expect(moved?.moves?.[0]?.files).toHaveLength(20);

    // The member approves another commit; a move still asked from `b` changes nothing.
    await runs.approveMerge(run.id, { sha: 'c'.repeat(40), userId: 'alice', at: 'later' });
    expect(
      (await runs.carryMergeApproval(run.id, 'b'.repeat(40), 'd'.repeat(40)))._unsafeUnwrap(),
    ).toBe(false);
    expect((await runs.get(run.id))._unsafeUnwrap()?.mergeApproval).toEqual({
      sha: 'c'.repeat(40),
      userId: 'alice',
      at: 'later',
    });
  });

  describe('splitting a run parked as too large', () => {
    const PARTS = [
      'Clear the client warnings',
      'Clear the server warnings',
      'Clear the core warnings',
    ];

    async function seedTooBig(factoryId: string, splitInto?: number[]) {
      const run = await seedRun(factoryId, 'needs_info', []);
      await createFactoryRunsRepository().update(run.id, {
        failureReason: 'needs info',
        triage: {
          decision: 'too_big',
          at: '2026-11-24T08:41:15Z',
          threadId: 'triage-1',
          items: PARTS,
          ...(splitInto && { splitInto }),
        },
      });
      return run;
    }

    test('opens the parts triage proposed, queues them, and ends the run done', async () => {
      const { github } = await watch();
      const factoryId = await enableFactory({ label: 'factory' });
      const run = await seedTooBig(factoryId);

      const split = await createFactoryRunControl().split(factoryId, run.id);

      const after = split._unsafeUnwrap();
      expect(after.state).toBe('done');
      expect(after.triage).toMatchObject({ decision: 'too_big', splitInto: [100, 101, 102] });
      expect(github.created.map((issue) => issue.title)).toEqual([
        'Clear the client warnings (part 1/3 of #7)',
        'Clear the server warnings (part 2/3 of #7)',
        'Clear the core warnings (part 3/3 of #7)',
      ]);
      // The parts wait in this factory's queue; no agent ran for the split.
      const queued = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
      expect(
        queued
          .filter((r) => r.state === 'requested')
          .map((r) => r.issueNumber)
          .sort(),
      ).toEqual([100, 101, 102]);
      // The parent lists them and is no longer the factory's.
      expect(github.comments.at(-1)).toMatchObject({ issue: 7 });
      expect(github.comments.at(-1)?.body).toContain('#100');
      expect(github.relabels).toContainEqual({ issue: 7, remove: 'factory', add: undefined });
    });

    test('a run that is not parked as too large is refused and opens nothing', async () => {
      const { github } = await watch();
      const factoryId = await enableFactory();
      const run = await seedRun(factoryId, 'failed', []);

      const split = await createFactoryRunControl().split(factoryId, run.id);

      expect(split.isErr() && split.error.kind).toBe('conflict');
      expect(github.created).toEqual([]);
    });

    test('parts an earlier attempt opened are not opened again', async () => {
      const { github } = await watch();
      const factoryId = await enableFactory();
      const run = await seedTooBig(factoryId, [55]);

      const split = await createFactoryRunControl().split(factoryId, run.id);

      expect(split._unsafeUnwrap().triage).toMatchObject({ splitInto: [55, 100, 101] });
      expect(github.created).toHaveLength(2);
      expect(github.created[0]?.title).toContain('part 2/3');
    });

    test('a part GitHub refuses leaves the run done with the ones opened, for a person to finish', async () => {
      const { github } = await watch({ github: { createIssueFailsFrom: 1 } });
      const factoryId = await enableFactory({ label: 'factory' });
      const run = await seedTooBig(factoryId);

      const split = await createFactoryRunControl().split(factoryId, run.id);

      expect(split._unsafeUnwrap().triage).toMatchObject({ splitInto: [100] });
      expect(github.comments.at(-1)?.body).toContain('could not be opened');
      // Incomplete: the parent goes to a person instead of just losing the label.
      expect(github.relabels.at(-1)).toMatchObject({ issue: 7, remove: 'factory' });
      expect(github.relabels.at(-1)?.add).toBeDefined();
    });

    test('nothing opened: the run stays parked and the member is told why', async () => {
      await watch({ github: { createIssueFailsFrom: 0 } });
      const factoryId = await enableFactory();
      const run = await seedTooBig(factoryId);

      const split = await createFactoryRunControl().split(factoryId, run.id);

      expect(split.isErr() && split.error.message).toContain('could be opened');
      const after = (await createFactoryRunsRepository().get(run.id))._unsafeUnwrap();
      expect(after?.state).toBe('needs_info');
    });
  });

  test('only a run held for its high risk can be approved', async () => {
    const factoryId = await enableFactory();
    const failed = await seedRun(factoryId, 'failed', []);
    const parked = (
      await createFactoryRunsRepository().start({
        factoryId,
        issueNumber: 8,
        threadIds: [],
        state: 'waiting_human',
      })
    )._unsafeUnwrap();
    await createFactoryRunsRepository().update(parked.id, { failureReason: 'review failed' });
    const control = createFactoryRunControl();

    for (const run of [failed, parked]) {
      const approved = await control.approveMerge('alice', factoryId, run.id, 'a'.repeat(12));
      expect(approved.isErr() && approved.error.kind).toBe('conflict');
    }
    const rows = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(rows.map((row) => row.mergeApproval)).toEqual([null, null]);
  });

  test('retrying keeps a completed implement step and runs the later steps again', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-ok', projectId: 'p1', userId: 'alice', status: 'completed' });
    seedThread(testDb.db, { id: 't-fix', projectId: 'p1', userId: 'alice', status: 'completed' });
    const run = await seedRun(factoryId, 'waiting_human', ['t-ok', 't-fix']);

    const retried = await createFactoryRunControl().retry(factoryId, run.id);

    expect(retried._unsafeUnwrap().threadIds).toEqual(['t-ok']);
  });

  // Run #229: the agent ended without committing, the run parked as "no
  // change", and each Retry replayed the finished thread to the same result.
  test('retrying a "no change" run starts a new agent instead of replaying its thread', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-none', projectId: 'p1', userId: 'alice', status: 'completed' });
    const run = await seedRun(factoryId, 'waiting_human', ['t-none']);
    await createFactoryRunsRepository().update(run.id, { failureReason: 'no change' });
    const { launcher } = await watch({ issues: [], waitThread: finishedThreads('completed') });

    const retried = await createFactoryRunControl().retry(factoryId, run.id);

    expect(retried._unsafeUnwrap().threadIds).toEqual([]);
    await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(1);
  });

  // Runs #228 / #229: a retry that started a new agent left the old failed
  // thread in the list under the same title, so deleting "the" run's thread
  // seemed to do nothing.
  test('a retry archives the threads it does not keep', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-old', projectId: 'p1', userId: 'alice', status: 'failed' });
    seedThread(testDb.db, { id: 't-busy', projectId: 'p1', userId: 'alice', status: 'running' });
    const run = await seedRun(factoryId, 'failed', ['t-old', 't-busy']);
    await watch({ issues: [], waitThread: finishedThreads('completed') });

    (await createFactoryRunControl().retry(factoryId, run.id))._unsafeUnwrap();

    const archived = (id: string) =>
      (
        testDb.sqlite.query('SELECT archived FROM threads WHERE id = ?').get(id) as {
          archived: number;
        }
      ).archived;
    expect(archived('t-old')).toBe(1);
    // A thread a member is still running is not taken from them.
    expect(archived('t-busy')).toBe(0);
  });

  test('a retry that keeps the implement thread leaves it in the list', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-ok', projectId: 'p1', userId: 'alice', status: 'completed' });
    seedThread(testDb.db, { id: 't-fix', projectId: 'p1', userId: 'alice', status: 'completed' });
    const run = await seedRun(factoryId, 'waiting_human', ['t-ok', 't-fix']);

    (await createFactoryRunControl().retry(factoryId, run.id))._unsafeUnwrap();

    const rows = testDb.sqlite
      .query("SELECT id, archived FROM threads WHERE id IN ('t-ok', 't-fix') ORDER BY id")
      .all();
    expect(rows).toEqual([
      { id: 't-fix', archived: 1 },
      { id: 't-ok', archived: 0 },
    ]);
  });

  test('only a failed or waiting run can be retried', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'merged', []);
    const retried = await createFactoryRunControl().retry(factoryId, run.id);
    expect(retried.isErr() && retried.error.kind).toBe('conflict');
  });

  test("a member's follow-up on a waiting run's thread takes the run over", async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-impl', projectId: 'p1', userId: 'alice', status: 'completed' });
    await seedParkedRun(factoryId, ['t-impl']);
    // The real wait: the replayed step reads t-impl's persisted status.
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      notify: async () => undefined,
    });

    // The owner's follow-up (noted by the message route) ran on t-impl and completed again.
    noteOwnerFollowUp('t-impl');
    await onFactoryThreadTerminal('t-impl', 'completed');

    await eventually(factoryId, (r) => r.state === 'merged');
    expect(launcher.calls).toHaveLength(0);
  });

  test('a completion with no owner follow-up since the run parked does not reopen it', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-s']);
    // A steer sharee's follow-up is never noted, and a duplicate terminal
    // write has no follow-up at all: neither moves the flow on to a merge.
    await onFactoryThreadTerminal('t-s', 'completed');
    // A note from before the run parked does not count either.
    noteOwnerFollowUp('t-s', Date.parse(run.completedAt!) - 1000);
    await onFactoryThreadTerminal('t-s', 'completed');
    const after = (await createFactoryRunsRepository().get(run.id))._unsafeUnwrap();
    expect(after!.state).toBe('waiting_human');
  });

  test('retrying while the runner is offline keeps the run, failed, instead of dropping it', async () => {
    const factoryId = await enableFactory();
    seedThread(testDb.db, { id: 't-bad', projectId: 'p1', userId: 'alice', status: 'failed' });
    const run = await seedRun(factoryId, 'failed', ['t-bad']);
    const poll = fakePoll();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', []),
      createPoll: poll.createPoll,
      launch: fakeLauncher('offline').launch,
      resolveRuntime,
      waitThread: pendingThreads,
      notify: async () => undefined,
    });

    (await createFactoryRunControl().retry(factoryId, run.id))._unsafeUnwrap();

    const after = await eventually(factoryId, (r) => r.state === 'failed');
    expect(after.id).toBe(run.id);
  });

  test('a follow-up that fails, or on an earlier thread, does not reopen the run', async () => {
    const factoryId = await enableFactory();
    const run = await seedParkedRun(factoryId, ['t-a', 't-b']);
    noteOwnerFollowUp('t-a');
    noteOwnerFollowUp('t-b');
    await onFactoryThreadTerminal('t-b', 'failed');
    await onFactoryThreadTerminal('t-a', 'completed');
    const after = (await createFactoryRunsRepository().get(run.id))._unsafeUnwrap();
    expect(after!.state).toBe('waiting_human');
  });
});

// Issue #328: `maxConcurrent` is checked in the same step as the write that
// puts a run in flight, so a Retry or take-over racing an admission cannot
// push the factory over its cap.
describe('factory capacity between admission and run controls (#328)', () => {
  const runsRepo = () => createFactoryRunsRepository();

  const inFlightCount = async (factoryId: string) =>
    (await runsRepo().countActive(factoryId))._unsafeUnwrap();

  async function seedParked(factoryId: string, issueNumber: number, threadId: string) {
    const run = (
      await runsRepo().start({ factoryId, issueNumber, threadIds: [threadId], state: 'working' })
    )._unsafeUnwrap();
    await runsRepo().updateInFlight(run.id, { state: 'waiting_human' });
    return (await runsRepo().get(run.id))._unsafeUnwrap()!;
  }

  /** A watcher whose GitHub reads of `issue` first run `during` (the member's click). */
  async function watchWithHook(
    issues: FactoryIssue[],
    issue: number,
    during: () => Promise<unknown>,
  ) {
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const github = fakeGithub('o/r', issues);
    const { getIssue, dependencies } = github;
    const hooked = <T>(number: number, read: () => ResultAsync<T, any>) =>
      number === issue ? ResultAsync.fromSafePromise(during()).andThen(read) : read();
    github.getIssue = (reader, number) => hooked(number, () => getIssue(reader, number));
    github.dependencies = dependencies && {
      ...dependencies,
      blockers: (reader, number) => hooked(number, () => dependencies.blockers(reader, number)),
    };
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
      notify: async () => undefined,
    });
    return { poll, launcher };
  }

  test('a Retry during a queued admission takes the slot; the admission is refused', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 1, mode: 'manual' });
    const parked = await seedParked(factoryId, 1, 't-p');
    const queued = (
      await runsRepo().enqueue({ factoryId, issueNumbers: [2], flowName: 'issue-to-merge' })
    )._unsafeUnwrap().queued[0]!;
    let retried: Awaited<ReturnType<ReturnType<typeof createFactoryRunControl>['retry']>> | null =
      null;
    const { poll, launcher } = await watchWithHook([], 2, async () => {
      retried ??= await createFactoryRunControl().retry(factoryId, parked.id);
    });

    await poll.ticks[0]!();

    expect(retried!.isOk()).toBe(true);
    expect((await runsRepo().get(parked.id))._unsafeUnwrap()!.state).toBe('queued');
    expect((await runsRepo().get(queued.id))._unsafeUnwrap()!.state).toBe('requested');
    expect(launcher.calls).toHaveLength(0);
    expect(await inFlightCount(factoryId)).toBe(1);
  });

  test('a Retry during a label admission takes the slot; no second run starts', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 1 });
    const parked = await seedParked(factoryId, 1, 't-p');
    let retried = false;
    const { poll, launcher } = await watchWithHook(
      [{ number: 3, title: 'c', url: 'u/3' }],
      3,
      async () => {
        if (retried) return;
        retried = true;
        (await createFactoryRunControl().retry(factoryId, parked.id))._unsafeUnwrap();
      },
    );

    await poll.ticks[0]!();

    expect(retried).toBe(true);
    expect(launcher.calls).toHaveLength(0);
    // The labelled issue stays in the queue, waiting for the slot.
    const all = (await runsRepo().list(factoryId))._unsafeUnwrap();
    expect(all.map((r) => [r.issueNumber, r.state]).sort()).toEqual([
      [1, 'queued'],
      [3, 'requested'],
    ]);
    expect(await inFlightCount(factoryId)).toBe(1);
  });

  test('a Retry on a full factory queues the run first in line, without a slot', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 1 });
    (await runsRepo().start({ factoryId, issueNumber: 1, state: 'working' }))._unsafeUnwrap();
    const sent = (
      await runsRepo().enqueue({ factoryId, issueNumbers: [3], flowName: 'issue-to-merge' })
    )._unsafeUnwrap().queued[0]!;
    const failed = (
      await runsRepo().start({ factoryId, issueNumber: 2, state: 'failed', threadIds: ['t-impl'] })
    )._unsafeUnwrap();

    const retried = await createFactoryRunControl().retry(factoryId, failed.id);

    expect(retried.isOk()).toBe(true);
    const run = (await runsRepo().get(failed.id))._unsafeUnwrap()!;
    expect(run.state).toBe('requested');
    expect(run.waitReason).toEqual({ kind: 'no-free-slot', blockers: [] });
    expect(run.currentStep).toBe(REOPENED_STEP);
    expect(await inFlightCount(factoryId)).toBe(1);
    // Ahead of the issue sent before it.
    const queue = (await runsRepo().queue(factoryId))._unsafeUnwrap();
    expect(queue.map((r) => r.id)).toEqual([failed.id, sent.id]);
  });

  test('a take-over on a full factory waits in the queue for the next slot', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 1 });
    const working = (
      await runsRepo().start({ factoryId, issueNumber: 1, state: 'working' })
    )._unsafeUnwrap();
    const parked = await seedParked(factoryId, 2, 't-take');
    testDb.sqlite
      .query('UPDATE factory_runs SET completed_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), parked.id);
    noteOwnerFollowUp('t-take');

    await onFactoryThreadTerminal('t-take', 'completed');

    const waiting = (await runsRepo().get(parked.id))._unsafeUnwrap()!;
    expect(waiting.state).toBe('requested');
    expect(waiting.threadIds).toEqual(parked.threadIds);
    expect(await inFlightCount(factoryId)).toBe(1);

    // The working run ends: the queue admits it with its threads to replay.
    await runsRepo().updateInFlight(working.id, { state: 'merged' });
    expect((await runsRepo().admit(factoryId, parked.id))._unsafeUnwrap()).toBe('admitted');
    expect((await runsRepo().get(parked.id))._unsafeUnwrap()!.currentStep).toBe(REOPENED_STEP);
  });

  test('concurrent Retries never put more runs in flight than maxConcurrent', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 2 });
    const failed = await Promise.all(
      [1, 2, 3, 4].map(async (issueNumber) =>
        (await runsRepo().start({ factoryId, issueNumber, state: 'failed' }))._unsafeUnwrap(),
      ),
    );
    const control = createFactoryRunControl();

    const results = await Promise.all(failed.map((run) => control.retry(factoryId, run.id)));

    // Every Retry is taken; the two beyond the limit wait in the queue.
    expect(results.filter((r) => r.isOk())).toHaveLength(4);
    expect(await inFlightCount(factoryId)).toBe(2);
    expect((await runsRepo().queue(factoryId))._unsafeUnwrap()).toHaveLength(2);
  });

  test('when a lane finish pull request merges, the watcher marks the lane finished, stops syncing it, and records the activity (8.2)', async () => {
    const factoryId = await enableFactory();
    const lanes = createFactoryLanesRepository();
    const lane = (
      await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' })
    )._unsafeUnwrap();
    (await lanes.setFinishPullRequest(lane.id, 77))._unsafeUnwrap();

    const poll = fakePoll();
    const github = fakeGithub('acme/repo', [], {
      prStates: { 77: 'merged' },
      laneSync: { heads: { main: 'base-new-sha', 'feature/auth': 'lane-sha' } },
    });
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: fakeLauncher().launch,
      resolveRuntime,
      waitThread: pendingThreads,
      notify: async () => undefined,
    });

    await poll.ticks[0]!();

    const after = (await lanes.list(factoryId))._unsafeUnwrap()[0]!;
    expect(after.state).toBe('finished');
    // Sync was not started because the lane finished first.
    expect(after.syncState).toBe('idle');
    expect(github.syncCalls).toEqual([]);
    const activities = testDb.sqlite
      .query<{ kind: string; title: string }, []>('SELECT kind, title FROM activities')
      .all();
    expect(
      activities.some(
        (a) =>
          a.kind === 'factory.finish_lane' && a.title.includes('auth') && a.title.includes('#77'),
      ),
    ).toBe(true);
  });
});

// Openspec factory-spec-stage, task 8.1 (and factory-spec-node): the spec stage
// through the real watcher, the built-in flow's spec step, spec writer,
// approval, implementer prompt and review loop.
describe('the spec stage, end to end', () => {
  const json = (value: unknown) => ['```json', JSON.stringify(value), '```'].join('\n');
  const CHECK = 'Log out ends the session';
  // The writer's draft, in the to-spec template (openspec factory-spec-node).
  const DRAFT = {
    problem: 'A user on a shared computer cannot end their session.',
    solution: 'The user menu offers Log out.',
    userStories: [
      {
        actor: 'signed-in user',
        feature: 'to log out from the user menu',
        benefit: 'nobody else uses my session',
      },
    ],
    decisions: [{ question: 'Where does Log out live?', answer: 'In the user menu' }],
    testing: { seams: ['The user menu component test'] },
    validation: [CHECK],
    contract: { acceptanceCriteria: ['A user can log out from the user menu'] },
  };
  const NEEDS_SPEC = json({
    decision: 'needs_spec',
    decisions: [{ question: 'Where does Log out live?', options: ['User menu', 'Header'] }],
    findings: ['The session store is src/auth/session.ts'],
  });
  const SPEC_TURNS = [
    json({ status: 'questions', questions: [{ question: 'Where does Log out live?' }] }),
    json({ status: 'draft', spec: DRAFT }),
  ];
  const METS_ALL = ['C0', 'C1'].map((id) => ({
    id,
    status: 'met',
    evidence: { kind: 'code', path: 'src/menu.ts', line: 1 },
  }));
  const review = (sha: string, met: boolean) =>
    json({
      sha,
      verdict: 'pass',
      criteria: METS_ALL,
      checklist: [{ item: CHECK, met }],
    });

  test('triage → questions → answer → draft → approve → implementer holds the spec → unmet item loops back → merged', async () => {
    // The built-in flow has a spec step: no setting turns the Spec stage on.
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    // The implementer's fix moves the pull request to a new commit, which gets its own review.
    const script: GithubScript = {};
    const head = () => script.head?.sha ?? 'sha-head';
    const github = fakeGithub('o/r', [{ number: 7, title: 'Logout', url: 'u/7' }], script);
    const launched: StartThreadInput[] = [];
    const followUps: Array<{ threadId: string; content: string }> = [];
    const notices: Array<{ title: string; body: string }> = [];
    let specTurn = 0;
    const reviewers: string[] = [];

    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: async (input) => {
        launched.push(input);
        return launcher.launch(input);
      },
      resolveRuntime,
      waitThread: finishedThreads('completed'),
      lastThreadMessage: async (id) => {
        if (id.startsWith('tri-')) return NEEDS_SPEC;
        if (id.startsWith('spec-')) return SPEC_TURNS[specTurn] ?? null;
        if (id.startsWith('rev-')) {
          if (!reviewers.includes(id)) reviewers.push(id);
          // The first reviewer finds the item unmet; the next one, after the fix, passes it.
          return review(head(), reviewers.indexOf(id) > 0);
        }
        return passingReview(id);
      },
      notify: async (_userId, notice) => notices.push(notice),
      followUp: async (_userId, threadId, content) => {
        followUps.push({ threadId, content });
        if (content.includes('Validation item not met'))
          script.head = { sha: 'sha-fixed', autoMerge: false };
        return ok(undefined);
      },
      // The regression proof holds for whatever commit is the head now.
      proof: () => ({
        startProof: async () => ok({ proofId: 'proof-1', state: 'done' }),
        pollProof: async () =>
          ok({
            state: 'done',
            result: {
              verdict: 'pass',
              headSha: head(),
              files: [],
              commands: [],
              baseSha: 'abc',
              outputTail: '',
            },
          }),
      }),
    });

    // 1. Triage parks the run on its spec: no comment, no slot, a read-only spec writer.
    await poll.ticks[0]!();
    const parked = await eventually(
      factoryId,
      (run) => run.state === 'needs_spec' && Boolean(run.spec?.threadId),
    );
    expect(github.comments).toEqual([]);
    expect((await createFactoryRunsRepository().countActive(factoryId))._unsafeUnwrap()).toBe(0);
    const writer = launched.find((input) => roleOfThreadTitle(String(input.body.title)) === 'spec');
    expect(writer?.body).toMatchObject({ readOnly: true, title: '[Factory spec] #7 Logout' });
    expect(Object.keys(writer?.body.roleInputs ?? {})).toContain('spec-decisions.md');
    const specThread = parked.spec!.threadId!;

    // 2. The writer's first turn asks the team.
    await onFactoryThreadTerminal(specThread, 'completed');
    let run = await eventually(factoryId, (r) => r.spec?.latest?.status === 'questions');
    expect(run.spec?.revision).toBe(1);
    expect(notices.map((notice) => notice.body)).toContain('The spec has 1 open question.');

    // 3. A member answers in the thread; the next turn is a draft.
    specTurn = 1;
    await onFactoryThreadTerminal(specThread, 'completed');
    run = await eventually(factoryId, (r) => r.spec?.latest?.status === 'draft');
    expect(run).toMatchObject({ state: 'needs_spec', spec: { revision: 2 } });

    // 4. A member approves the draft they saw: back in the queue with its contract.
    const approved = await createFactoryRunControl().approveSpec('alice', factoryId, run.id, 2);
    expect(approved._unsafeUnwrap()).toMatchObject({
      triage: { decision: 'ready', fromSpec: true },
      spec: { approved: { revision: 2, by: 'alice' } },
    });

    // 5. Admitted again: no new triage, and the implementer's prompt holds the spec.
    await poll.ticks[0]!();
    const merged = await eventually(factoryId, (r) => r.state === 'merged');
    // Openspec factory-gate-outcomes: triage held the run for a spec, a member got it past.
    const { readGateOutcomes } =
      await import('../../../services/factory/runs/factory-gate-outcomes.js');
    const gates = (await readGateOutcomes(factoryId, '1970-01-01'))._unsafeUnwrap();
    expect(gates.find((g) => g.gate === 'triage')).toMatchObject({
      outcome: 'hold',
      reason: 'needs_spec',
      state: 'resolved',
      resolvedBy: 'person',
    });
    expect(gates).toContainEqual(
      expect.objectContaining({ gate: 'spec', outcome: 'pass', reason: 'approved' }),
    );
    const triages = launched.filter(
      (input) => roleOfThreadTitle(String(input.body.title)) === 'triage',
    );
    expect(triages).toHaveLength(1);
    const implementer = launched.find(isImplementerLaunch);
    const prompt = String(implementer?.body.prompt);

    expect(prompt).toContain('decisions are not yours to change');
    expect(prompt).toContain('Where does Log out live? — In the user menu');
    expect(prompt).toContain(
      '1. As a signed-in user, I want to log out from the user menu, so that nobody else uses my session',
    );
    expect(prompt).toContain('- Seam: The user menu component test');
    expect(prompt).toContain(CHECK);

    // 6. The first review found the item unmet: it went to the implementer as a high finding.
    const fix = followUps.find((f) => f.content.includes('Validation item not met'));
    expect(fix?.content).toContain(`[high] Validation item not met: ${CHECK}`);
    expect(fix?.threadId).toBe('t-1');
    const reviewPrompt = launched.find(
      (input) => roleOfThreadTitle(String(input.body.title)) === 'review',
    );
    expect(String(reviewPrompt?.body.prompt)).toContain(`- ${CHECK}`);
    expect(reviewers.length).toBeGreaterThanOrEqual(2);
    expect(github.merges).toBe(1);
    expect(merged.reviews.map((r) => [r.sha, r.verdict])).toEqual([
      ['sha-head', 'fail'],
      ['sha-fixed', 'pass'],
    ]);
  });
});

// Issue #604: a base branch that no longer exists on GitHub.
describe('a base branch missing on GitHub', () => {
  const issue7 = [{ number: 7, title: 'Fix it', url: 'u/7' }];

  async function start(
    script: GithubScript,
    waitThread: (id: string, signal: AbortSignal) => Promise<any>,
  ) {
    const factoryId = await enableFactory();
    const poll = fakePoll();
    const launcher = fakeLauncher();
    const github = fakeGithub('o/r', issue7, script);
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread,
      cleanupMerged: async () => {},
    });
    await poll.ticks[0]!();
    return { factoryId, launcher, github, poll };
  }

  test('holds the run at admission, before any agent, with the branch named', async () => {
    const script: GithubScript = { mergeInto: { branch: 'gone' }, missingBranches: ['gone'] };
    // Saved before the branch was deleted (this service reads no GitHub).
    await createFactorySettingsService().save('alice', 'p1', {
      enabled: false,
      baseBranch: 'gone',
    });
    const { factoryId, launcher } = await start(script, pendingThreads);

    const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    expect(run).toMatchObject({
      state: 'requested',
      waitReason: { kind: 'base-missing', blockers: [], detail: 'gone' },
      threadIds: [],
    });
    expect(launcher.calls).toHaveLength(0);
    // The factory warns while its base is missing.
    const settings = (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap();
    expect(settings!.blockedReason).toContain('base branch `gone` no longer exists on GitHub');
  });

  test('a base GitHub could not be read for does not hold the run', async () => {
    const { launcher } = await start({ branchesUnreadable: true }, pendingThreads);
    expect(launcher.calls).toHaveLength(1);
  });

  test("a queued run whose stored base is gone moves to the factory's current base", async () => {
    const script: GithubScript = { mergeInto: { branch: 'develop' }, missingBranches: ['old'] };
    const factoryId = await enableFactory();
    const queued = await createFactoryRunsRepository().enqueue({
      factoryId,
      issueNumbers: [7],
      issueTitles: new Map([[7, 'Fix it']]),
      flowName: 'issue-to-merge',
      source: 'manual',
    });
    expect(queued.isOk()).toBe(true);
    const [run] = (await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap();
    testDb.sqlite.run(`UPDATE factory_runs SET base_branch = 'old' WHERE id = ?`, [run!.id]);
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github: fakeGithub('o/r', issue7, script),
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
    });
    await poll.ticks[0]!();

    expect(launcher.calls).toHaveLength(1);
    expect(launcher.calls[0]!.body).toMatchObject({ baseBranch: 'develop' });
    const after = (await createFactoryRunsRepository().get(run!.id))._unsafeUnwrap();
    expect(after!.baseBranch).toBe('develop');
  });

  test('a run whose base went missing waits at create_pr, and a retry after the setting changed uses the new base', async () => {
    const script: GithubScript = { missingBranches: [] };
    // The base is deleted while the agent works: after admission, before create_pr.
    const waitThread = async (threadId: string) => {
      if (!threadId.startsWith('tri-')) script.missingBranches = ['main'];
      return { status: 'completed' as const, output: 'done' };
    };
    const { factoryId, github } = await start(script, waitThread);

    const parked = await eventually(factoryId, (r) => r.state === 'waiting_human');
    expect(parked.failureReason).toBe('base branch `main` no longer exists on GitHub');
    expect(parked.currentStep).toBe('pull-request');
    expect(parked.baseBranch).toBe('main');
    expect(github.merges).toBe(0);

    // The member points the factory at another branch, then retries.
    script.mergeInto = { branch: 'develop' };
    const retried = await createFactoryRunControl().retry(factoryId, parked.id);
    expect(retried._unsafeUnwrap().baseBranch).toBe('develop');
    const merged = await eventually(factoryId, (r) => r.state === 'merged');
    expect(merged.baseBranch).toBe('develop');
  });
});

// Issue #777: every tick asked for the default branch's head twice or more, and
// for each issue it waits on with a request of its own.
describe('what a tick asks GitHub (issue #777)', () => {
  /** The repository as GitHub has it now; a test changes it between ticks. */
  interface Remote {
    sha: string;
    headFails?: boolean;
    closed: number[];
    updated: Record<number, string>;
    missing: number[];
    files: Record<string, string>;
  }

  const issueOf = (remote: Remote, number: number) => ({
    number,
    title: `Issue ${number}`,
    state: remote.closed.includes(number) ? 'closed' : 'open',
    created: '2026-01-01T00:00:00Z',
    updated: remote.updated[number] ?? '2026-01-01T00:00:00Z',
  });

  /** GitHub's REST and GraphQL answers for `remote`, over HTTP, with each request recorded. */
  function remoteFetch(remote: Remote, requests: string[]) {
    return fakeFetch(async (url, init) => {
      const path = url.replace('https://api.github.com', '');
      requests.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/repos/o/r') return Response.json({ default_branch: 'main' });
      if (path === '/repos/o/r/commits/HEAD') {
        return remote.headFails
          ? new Response('bad gateway', { status: 502 })
          : Response.json({ sha: remote.sha });
      }
      const one = /^\/repos\/o\/r\/issues\/(\d+)$/.exec(path);
      if (one) {
        const issue = issueOf(remote, Number(one[1]));
        if (remote.missing.includes(issue.number)) return new Response('', { status: 404 });
        return Response.json({
          ...issue,
          html_url: `u/${issue.number}`,
          created_at: issue.created,
          updated_at: issue.updated,
          labels: [],
        });
      }
      if (path !== '/graphql') return new Response('not found', { status: 404 });
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      const numbers = [...query.matchAll(/issueOrPullRequest\(number: (\d+)\)/g)].map((m) =>
        Number(m[1]),
      );
      const answers = numbers.map((number) => {
        const issue = issueOf(remote, number);
        return [
          `issue${number}`,
          remote.missing.includes(number)
            ? null
            : {
                kind: 'Issue',
                number,
                title: issue.title,
                url: `u/${number}`,
                state: issue.state.toUpperCase(),
                createdAt: issue.created,
                updatedAt: issue.updated,
                labels: { nodes: [] },
              },
        ];
      });
      return Response.json({ data: { repository: Object.fromEntries(answers) } });
    });
  }

  /** A watcher whose head and issue reads go over HTTP to `remote`. */
  async function watchRemote(over: Partial<Remote> = {}, script: GithubScript = {}) {
    const remote: Remote = {
      sha: 'a'.repeat(40),
      closed: [],
      updated: {},
      missing: [],
      files: {},
      ...over,
    };
    const requests: string[] = [];
    const reads = createFactoryRepoReads(
      'o/r',
      createRepoGithub({
        tokenFor: () => okAsync('tok'),
        fetch: remoteFetch(remote, requests),
      }),
      async () => null,
      { defaultBranches: new Map() },
    );
    const failed = (error: { message: string }) => ({
      kind: 'transient' as const,
      message: error.message,
    });
    const github = fakeGithub('o/r', [], script);
    const readFiles: string[] = [];
    github.defaultBranchHead = () => reads.defaultBranchHead().mapErr(failed);
    github.getIssue = (_reader, number) => reads.getIssue(number).mapErr(failed);
    github.getIssues = (_reader, numbers) => reads.getIssues(numbers).mapErr(failed);
    github.readFileAt = (_reader, path, ref) => {
      readFiles.push(`${path}@${ref}`);
      return okAsync({ ...proofReadyFlowFiles(), ...remote.files }[path] ?? null);
    };
    // The host can integrate, so the tick looks at the base for early integration.
    github.pullRequests.integrationFor = () =>
      ({
        changedPaths: () => okAsync([]),
        pullRequestMergeability: () => okAsync({ mergeable: true, headSha: 'h' }),
        // SAFETY: early integration only asks these two of the landing host.
      }) as never;
    const poll = fakePoll();
    const launcher = fakeLauncher();
    await startWatcherWithProof({
      ports,
      github,
      createPoll: poll.createPoll,
      launch: launcher.launch,
      resolveRuntime,
      waitThread: pendingThreads,
      notify: async () => undefined,
    });
    /** One tick, and what it asked GitHub. */
    const tick = async () => {
      requests.length = 0;
      await poll.ticks[0]!();
      return [...requests];
    };
    return { remote, github, tick, readFiles, launcher };
  }

  const runs = () => createFactoryRunsRepository();
  const OPEN_BLOCKER: IssueBlocker = { number: 99, repo: 'o/r', open: true };
  const ASKED_AT = '2026-06-01T00:00:00Z';

  async function seedWaiting(factoryId: string, issueNumber: number) {
    const run = (
      await runs().start({
        factoryId,
        issueNumber,
        threadIds: [],
        state: 'needs_info',
        source: 'manual',
      })
    )._unsafeUnwrap();
    await runs().update(run.id, {
      triage: { decision: 'needs_info', at: ASKED_AT, items: ['Which one?'] },
    });
    return run.id;
  }

  async function seedSplit(factoryId: string, issueNumber: number, parts: number[]) {
    const run = (
      await runs().start({ factoryId, issueNumber, threadIds: [], state: 'done' })
    )._unsafeUnwrap();
    await runs().update(run.id, {
      triage: { decision: 'too_big', at: ASKED_AT, items: [], splitInto: parts },
    });
    return run.id;
  }

  const stateOf = async (runId: string) => (await runs().get(runId))._unsafeUnwrap()!.state;
  const heads = (asked: string[]) =>
    asked.filter((request) => request === 'GET /repos/o/r/commits/HEAD').length;

  test("a tick with nothing to do asks for the default branch's head once, and the next one again", async () => {
    await enableFactory();
    const { tick } = await watchRemote();

    expect(heads(await tick())).toBe(1);
    const second = await tick();
    expect(second).toEqual(['GET /repos/o/r/commits/HEAD']);
  });

  test('admission shares the head: a queued issue adds no read of it in the tick', async () => {
    const factoryId = await enableFactory({ mode: 'manual' });
    // Blocked, so its flow is read for its proof rules and no run starts.
    const { tick, readFiles } = await watchRemote({}, { blockers: { 5: [OPEN_BLOCKER] } });
    await runs().enqueue({ factoryId, issueNumbers: [5], flowName: 'issue-to-merge' });

    expect(heads(await tick())).toBe(1);
    expect(readFiles).toContain(`.funny/workflows/issue-to-merge.yaml@${'a'.repeat(40)}`);
  });

  test('a head that could not be read is asked again on the next tick', async () => {
    await enableFactory();
    const { remote, tick, readFiles } = await watchRemote({ headFails: true });
    expect(heads(await tick())).toBe(1);
    expect(readFiles).toEqual([]);

    remote.headFails = false;
    expect(heads(await tick())).toBe(1);
    expect(readFiles).toEqual([`.funny/factory.yaml@${'a'.repeat(40)}`]);
  });

  test('a change of .funny/factory.yaml is noticed on the next tick', async () => {
    await enableFactory();
    const { remote, tick } = await watchRemote();
    const blocked = async () =>
      (await createFactorySettingsService().get('alice', 'p1'))._unsafeUnwrap()?.blockedReason;
    await tick();
    expect(await blocked()).toBeNull();

    remote.sha = 'b'.repeat(40);
    remote.files = { '.funny/factory.yaml': 'no_such_setting: 1\n' };
    await tick();
    expect(await blocked()).toContain('Invalid .funny/factory.yaml');
  });

  test('the requests of a tick do not grow with the issues it waits on', async () => {
    const factoryId = await enableFactory({ mode: 'manual' });
    const blockers: Record<number, IssueBlocker[]> = {};
    const { tick } = await watchRemote({}, { blockers });
    /** One more of each: a run waiting for information, a split issue, a queued issue. */
    const seedOneOfEach = async (n: number) => {
      await seedWaiting(factoryId, 100 + n);
      await seedSplit(factoryId, 200 + n, [300 + n, 400 + n]);
      blockers[500 + n] = [OPEN_BLOCKER];
      await runs().enqueue({ factoryId, issueNumbers: [500 + n], flowName: 'issue-to-merge' });
    };
    await seedOneOfEach(1);
    await tick();
    const withOne = await tick();
    for (const n of [2, 3, 4, 5]) await seedOneOfEach(n);
    const withFive = await tick();

    expect(withFive.filter((request) => /\/issues\/\d+$/.test(request))).toEqual([]);
    expect(withFive).toHaveLength(withOne.length);
  });

  test('runs to resume read their issues in one request', async () => {
    const factoryId = await enableFactory({ maxConcurrent: 3 });
    for (const issueNumber of [1, 2, 3]) {
      await runs().start({ factoryId, issueNumber, threadIds: [], state: 'queued' });
    }
    // An unreadable issue holds only its own run.
    const { tick, launcher } = await watchRemote({ missing: [2] });

    const asked = await tick();
    await eventually(factoryId, () => launcher.calls.length === 2);

    expect(asked.filter((request) => /\/issues\/\d+$/.test(request))).toEqual([]);
    expect(launcher.calls.map((call) => call.body.title).sort()).toEqual([
      '[Factory] #1 Issue 1',
      '[Factory] #3 Issue 3',
    ]);
  });

  test('an answered and a closed issue are noticed on the next tick, a missing one is left waiting', async () => {
    // A paused queue: what leaves `needs_info` stays `requested` for the test to see.
    const factoryId = await enableFactory({ maxConcurrent: 1, mode: 'manual' });
    await runs().start({ factoryId, issueNumber: 50, threadIds: ['t-x'], state: 'working' });
    const [answered, closed, missing, quiet] = [
      await seedWaiting(factoryId, 1),
      await seedWaiting(factoryId, 2),
      await seedWaiting(factoryId, 3),
      await seedWaiting(factoryId, 4),
    ];
    const { remote, tick } = await watchRemote();
    await tick();
    for (const id of [answered, closed, missing, quiet]) {
      expect(await stateOf(id)).toBe('needs_info');
    }

    remote.updated = { 1: '2026-07-01T00:00:00Z', 3: '2026-07-01T00:00:00Z' };
    remote.closed = [2];
    remote.missing = [3];
    await tick();
    expect(await stateOf(answered)).toBe('requested');
    expect(await stateOf(closed)).toBe('requested');
    expect(await stateOf(missing)).toBe('needs_info');
    expect(await stateOf(quiet)).toBe('needs_info');

    remote.missing = [];
    await tick();
    expect(await stateOf(missing)).toBe('requested');
  });

  test('the last part of a split issue closes it on the next tick', async () => {
    const factoryId = await enableFactory();
    await seedSplit(factoryId, 20, [21, 22]);
    const { remote, github, tick } = await watchRemote({ closed: [21] });
    await tick();
    expect(github.closedIssues).toEqual([]);

    remote.closed = [21, 22];
    await tick();
    expect(github.closedIssues).toEqual([20]);
  });

  test('a queued issue closed since the last tick is dropped, an unreadable one stays', async () => {
    const factoryId = await enableFactory({ mode: 'manual' });
    const open = [OPEN_BLOCKER];
    const { remote, tick, launcher } = await watchRemote({}, { blockers: { 5: open, 6: open } });
    const { queued } = (
      await runs().enqueue({ factoryId, issueNumbers: [5, 6], flowName: 'issue-to-merge' })
    )._unsafeUnwrap();
    await tick();
    expect(await stateOf(queued[0]!.id)).toBe('requested');

    remote.closed = [5, 6];
    remote.missing = [6];
    await tick();
    expect(await stateOf(queued[0]!.id)).toBe('stopped');
    expect(await stateOf(queued[1]!.id)).toBe('requested');
    expect(launcher.calls).toEqual([]);
  });
});
