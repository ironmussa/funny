/**
 * The issue factory of a project (change issue-factory): inputs and answers of
 * the `factory` tRPC procedures. Each user configures their own factory for a
 * project; runs are written by the server's watcher and only read here.
 */

import { z } from 'zod';

import type { FactoryMemberChangeKind } from './factory-change-kind.js';
import type { FactoryDefinitionStatus, FactorySettingSources } from './factory-definition.js';
import type { FactoryMergeCheck } from './factory-outcomes.js';
import type { FactoryRunBranchProblem } from './factory-run-branch-flow.js';
import type {
  FactoryRunControl,
  FactoryRunReason,
  FactoryRunState,
} from './factory-run-vocabulary.js';
import type { FactoryRunWait } from './factory-run-waits.js';
import {
  factoryChecklistAnswerSchema,
  factoryCommitSpecPathSchema,
  contractOf,
  factoryChangeKindSchema,
  type FactoryContract,
  type FactoryTriage,
  type FactoryRunSpec,
} from './factory-spec.js';
import {
  factoryAgentChoiceSchema,
  factoryEffortLevelSchema,
  factoryStageAgentsSchema,
} from './factory-stage-agents.js';
import type { FactoryStageAgents, FactoryStageAgentView } from './factory-stage-agents.js';
import type { FactoryUnlinkedBlockers } from './factory-unlinked-blockers.js';

export * from './factory-spec.js';
export * from './factory-change-kind.js';
export * from './factory-run-vocabulary.js';
export * from './factory-run-branch-flow.js';
export * from './factory-stage-agents.js';

const projectId = z.string().min(1);

/**
 * A flow is named like a workflow file (`issue-to-merge`): it is looked up in
 * the workflow catalog, so path separators and leading dots are refused.
 */
export const factoryFlowNameSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9._-]{0,63}$/,
    'Flow names use lowercase letters, digits, ".", "_" and "-"',
  );
const flowName = factoryFlowNameSchema;

/**
 * One GitHub label. A comma would make the issue search match several labels
 * at once (GitHub reads `labels=a,b` as "both"), so it is refused.
 */
export const factoryLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => !value.includes(','), 'A label cannot contain a comma');
const label = factoryLabelSchema;

export const factoryProjectInput = z.object({ projectId }).strict();

/** One run of the caller's factory for the project (stop, retry). */
export const factoryRunInput = z.object({ projectId, runId: z.string().min(1) }).strict();

/**
 * Retry one run. `discardUnsaved`: the member confirmed losing the uncommitted
 * changes the run's earlier worktrees hold, so the retry removes them anyway.
 */
export const factoryRetryRunInput = z
  .object({ projectId, runId: z.string().min(1), discardUnsaved: z.boolean().optional() })
  .strict();

/** A worktree of a run's earlier attempt that holds work a retry would lose. */
export interface FactoryUnsavedWorktree {
  worktreePath: string;
  dirtyFileCount: number;
  unpushedCommitCount: number;
}

/**
 * What a retry did: the run back in flight, or nothing, because the run's
 * earlier worktrees hold unsaved work the member has to agree to discard.
 */
export type FactoryRetryResult =
  | { outcome: 'retried'; run: FactoryRun }
  | { outcome: 'unsaved-work'; worktrees: FactoryUnsavedWorktree[] };

/**
 * What closing a replaced run's pull request did. `merged`: it had been
 * merged, so nothing was closed and its branch was left alone.
 */
export interface FactoryReplacedPrClose {
  outcome: 'closed' | 'already-closed' | 'merged';
  /** Whether its branch is gone from GitHub. */
  branchDeleted: boolean;
}

/**
 * A member's approval of a held high-risk merge. `expectedSha` is the commit
 * the member was shown: the approval is refused when the run is held on
 * another one (openspec factory-agent-tools).
 */
/**
 * A member saying a run triage classed as a lint cleanup is not one
 * (`lintCleanup: false`), or taking that back (`true`). Like an approval, only
 * a member's own session sends it: never an agent.
 */
export const factoryLintCleanupInput = z
  .object({ projectId, runId: z.string().min(1), lintCleanup: z.boolean() })
  .strict();

/**
 * A member's word about what a run is, which changes how its risk is classed.
 * `not-lint-cleanup`: the member overrules triage, which classed the run as a
 * lint cleanup (`lintCleanupSource`). Only a veto: a member never marks a run
 * as one, the category comes from triage and the rules it names.
 */
export const factoryRiskWaiverSchema = z.object({
  kind: z.enum(['not-lint-cleanup']),
  /** Who marked it. */
  userId: z.string(),
  at: z.string(),
});
export type FactoryRiskWaiver = z.infer<typeof factoryRiskWaiverSchema>;

/** The longest reason a member (or an agent) may give for putting a run on hold. */
export const FACTORY_HOLD_REASON_MAX = 300;

/** Why a run is on hold, in a member's words (e.g. "blocked by an upstream bug"). */
export const factoryHoldReason = z.string().trim().min(1).max(FACTORY_HOLD_REASON_MAX);

/** A member putting one run of their factory on hold, with the reason. */
export const factoryHoldRunInput = z
  .object({ projectId, runId: z.string().min(1), reason: factoryHoldReason })
  .strict();

/**
 * The label the factory puts on the issue of a run on hold (and takes off when
 * the run is released). The watcher never takes an issue carrying it.
 */
export const FACTORY_ON_HOLD_LABEL = 'on-hold';

export const factoryApproveMergeInput = z
  .object({ projectId, runId: z.string().min(1), expectedSha: z.string().min(7) })
  .strict();

/**
 * What a factory admits (change factory-manual-queue): `manual`, only the
 * issues sent to it; `automatic`, also the open issues carrying its label.
 */
export const factoryMode = z.enum(['manual', 'automatic']);
export type FactoryMode = z.infer<typeof factoryMode>;

/**
 * Which changes a factory merges by itself (change factory-agent-roles):
 * `low_risk`, only changes the server classed low risk; `all`, every reviewed one.
 */
export type FactoryAutoMerge = 'low_risk' | 'all';

/** At most this many sensitive path globs per factory. */
export const MAX_SENSITIVE_PATHS = 50;

/**
 * A change with more counted lines than this is high risk, unless the factory
 * sets its own limit (`maxLowRiskLines`, within `LOW_RISK_LINES_RANGE`).
 */
export const DEFAULT_MAX_LOW_RISK_LINES = 400;
export const LOW_RISK_LINES_RANGE = { min: 10, max: 100_000 } as const;

/**
 * The largest adjustment a merge approval follows, in lines of the pull
 * request's change that differ from the approved commit (openspec
 * factory-approval-survives-integration). 0 (the default): only the same change.
 */
export const APPROVAL_ADJUST_LINES_RANGE = { min: 0, max: 200 } as const;

/** At most this many globs a factory leaves out of a change's size. */
export const MAX_SIZE_IGNORED_PATHS = 50;

/**
 * Globs whose files never make two runs wait for each other when their likely
 * paths overlap (translations: nearly every user-facing change adds keys there,
 * and those merge). The factory's default for `overlapIgnoredPaths`.
 */
export const DEFAULT_OVERLAP_IGNORED_PATHS: readonly string[] = ['**/locales/**', '**/i18n/**'];

/** The stage whose limit (one per repository and base branch) no setting changes. */
export const MERGE_STAGE = 'merge';

/**
 * The merge queue's batches (openspec factory-integration D2): how many ready
 * pull requests one batch tests together (1: one at a time), and how long it
 * waits to gather them.
 */
export const factoryBatchSchema = z
  .object({
    size: z.number().int().min(1).max(10),
    waitSeconds: z.number().int().min(0).max(600),
  })
  .strict();
export type FactoryBatchSettings = z.infer<typeof factoryBatchSchema>;
export const DEFAULT_FACTORY_BATCH: FactoryBatchSettings = { size: 5, waitSeconds: 60 };

export type FactoryDependencies = 'wait' | 'stack';

/** A stacked run's blocker (D10): its run, its issue, its branch, and whether this run's PR was retargeted. */
export const factoryStackedOnSchema = z.object({
  runId: z.string(),
  issueNumber: z.number().int().positive(),
  branch: z.string(),
  /** The pull request now targets the default branch: the blocker landed. */
  retargeted: z.boolean().default(false),
});
export type FactoryStackedOn = z.infer<typeof factoryStackedOnSchema>;

/**
 * A member's approval to merge a high-risk change the factory held: for one
 * commit only, so a later push needs a new one.
 */
export const factoryMergeApprovalSchema = z.object({
  /** The head commit approved; the merge gate lets only this commit through. */
  sha: z.string().min(7),
  /** Who approved it. */
  userId: z.string(),
  at: z.string(),
  /**
   * The commit actually approved, when `sha` is a merge of it with the base
   * branch that settled nothing: the change the member approved is the same.
   */
  carriedFrom: z.string().optional(),
  /** The stable keys of the risk reasons the approved commit had (`factory-risk`). */
  riskKeys: z.array(z.string()).optional(),
  /** The files the approved commit changed, as the code host listed them. */
  paths: z.array(z.string()).optional(),
  /**
   * Each time the approval moved to another commit (openspec
   * factory-approval-survives-integration): `same`, the pull request's change
   * did not differ; `adjustment`, it differed by `lines` in `files`.
   */
  moves: z
    .array(
      z.object({
        to: z.string(),
        at: z.string(),
        kind: z.enum(['same', 'adjustment']),
        lines: z.number().int().min(0),
        files: z.array(z.string()),
        /** Of `files`, those the approved change did not touch and the base brought (factory-approval-follows-base-code). */
        baseFiles: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  /**
   * Why this approval does not cover a later commit the run was held on, and
   * what differs (openspec factory-merge-fewer-bounces, D2). Computed by the
   * factory from the runner's comparison, never by an agent. A new approval
   * replaces the whole record, so it has none.
   */
  gap: z
    .object({
      /** The held commit the approval does not cover. */
      to: z.string(),
      at: z.string(),
      /** Lines of the pull request's change that differ; null when it could not be compared. */
      lines: z.number().int().min(0).nullable(),
      /** The files in which it differs, at most `MAX_APPROVAL_GAP_FILES`. */
      files: z.array(z.string()),
      /** How many more files differ than `files` lists. */
      moreFiles: z.number().int().min(0),
      /** The ones of `files` the approved change did not touch. */
      newFiles: z.array(z.string()),
      /** Of `newFiles`, those the base brought, which an adjustment may touch (factory-approval-follows-base-code). */
      baseFiles: z.array(z.string()).optional(),
      /** The risk reasons (stable keys) the approved commit did not have. */
      newRiskKeys: z.array(z.string()),
      /** Why the approval did not follow, as the hold says it. */
      reason: z.string(),
    })
    .optional(),
});
export type FactoryMergeApproval = z.infer<typeof factoryMergeApprovalSchema>;
export type FactoryApprovalMove = NonNullable<FactoryMergeApproval['moves']>[number];
export type FactoryApprovalGap = NonNullable<FactoryMergeApproval['gap']>;

/** The files a gap lists; the rest is a count. */
export const MAX_APPROVAL_GAP_FILES = 20;

/**
 * What changed since the commit a member approved, for a run held on
 * `heldSha`: the approval's gap when it is about that commit, else null (no
 * earlier approval, or a gap of a head the run has left).
 */
export function approvalGapFor(
  approval: FactoryMergeApproval | null | undefined,
  heldSha: string | null | undefined,
): (FactoryApprovalGap & { approvedSha: string; approvedBy: string }) | null {
  const gap = approval?.gap;
  if (!approval || !gap || !heldSha || gap.to !== heldSha) return null;
  return { ...gap, approvedSha: approval.carriedFrom ?? approval.sha, approvedBy: approval.userId };
}

/** What the factory does with an issue triage finds too large for one change. */
export type FactoryTooBig = 'ask' | 'split';

/** What a label starts with to name a lane, unless the factory says otherwise (change factory-lanes). */
export const DEFAULT_LANE_LABEL_PREFIX = 'lane:';
/** What a lane's branch starts with, unless the factory says otherwise. */
export const DEFAULT_LANE_BRANCH_PREFIX = 'lane/';

/**
 * A branch name the factory may merge into: what git accepts as a branch
 * (`git check-ref-format --branch`), kept to the common subset. Empty means the
 * repository's default branch.
 */
export const factoryBaseBranchSchema = z
  .string()
  .trim()
  .max(200)
  .refine(
    (name) =>
      name === '' ||
      (/^[A-Za-z0-9._/-]+$/.test(name) &&
        !name.startsWith('-') &&
        !name.startsWith('/') &&
        !name.endsWith('/') &&
        !name.endsWith('.') &&
        !name.endsWith('.lock') &&
        !name.includes('..') &&
        !name.includes('//') &&
        !name.split('/').some((part) => part.startsWith('.'))),
    'Not a valid branch name',
  );

/** A lane label prefix: some text without spaces, such as `lane:`. */
export const factoryLaneLabelPrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .refine((prefix) => !/\s/.test(prefix), { message: 'Must not contain spaces' });

/** A lane branch prefix: what, followed by a lane's name, is a branch name (`lane/`). */
export const factoryLaneBranchPrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((prefix) => factoryBaseBranchSchema.safeParse(`${prefix}x`).success, {
    message: 'Not the start of a valid branch name',
  });

/** At most this many bots may be listed whose pull request comments count. */
export const MAX_PR_COMMENT_BOTS = 20;

export const factoryStageLimitsSchema = z
  .record(z.string().min(1).max(64), z.number().int().min(1).max(20))
  .refine(
    (limits) => !(MERGE_STAGE in limits),
    'The merge limit cannot be changed: merges are one at a time per repository',
  );

export const saveFactorySettingsInput = z
  .object({
    projectId,
    enabled: z.boolean(),
    mode: factoryMode.optional(),
    label: label.optional(),
    flowName: flowName.optional(),
    maxConcurrent: z.number().int().min(1).max(20).optional(),
    autoMerge: z.enum(['low_risk', 'all']).optional(),
    sensitivePaths: z.array(z.string().trim().min(1).max(200)).max(MAX_SENSITIVE_PATHS).optional(),
    /** Whether a change's size makes it high risk (off by default). */
    sizeGateEnabled: z.boolean().optional(),
    maxLowRiskLines: z
      .number()
      .int()
      .min(LOW_RISK_LINES_RANGE.min)
      .max(LOW_RISK_LINES_RANGE.max)
      .optional(),
    sizeIgnoredPaths: z
      .array(z.string().trim().min(1).max(200))
      .max(MAX_SIZE_IGNORED_PATHS)
      .optional(),
    overlapIgnoredPaths: z
      .array(z.string().trim().min(1).max(200))
      .max(MAX_SIZE_IGNORED_PATHS)
      .optional(),
    approvalAdjustMaxLines: z
      .number()
      .int()
      .min(APPROVAL_ADJUST_LINES_RANGE.min)
      .max(APPROVAL_ADJUST_LINES_RANGE.max)
      .optional(),
    stageLimits: factoryStageLimitsSchema.optional(),
    /** Provider / model / effort per agent step id; never a permission mode or tool list. */
    stepOverrides: z.lazy(() => factoryStepOverridesSchema).optional(),
    /** Provider / model / effort per own stage of the factory (openspec factory-stage-agents). */
    stageAgents: factoryStageAgentsSchema.optional(),
    batch: factoryBatchSchema.optional(),
    /** An issue whose blocker is in flight: start on its branch (the default), or wait for it (D10). */
    dependencies: z.enum(['wait', 'stack']).optional(),
    /** An issue triage finds too large: propose the split on it, or open its parts as issues. */
    tooBig: z.enum(['ask', 'split']).optional(),
    /** Where the implementer commits an approved spec; empty: it is not committed. */
    commitSpecPath: factoryCommitSpecPathSchema.optional(),
    /** Whether a run parked for a member's approval keeps its likely paths (at most 12 hours). */
    holdPathsAwaitingApproval: z.boolean().optional(),
    /** The branch the factory's pull requests merge into; empty: the repository's default branch. */
    baseBranch: factoryBaseBranchSchema.optional(),
    /** What a label starts with to name a lane (`lane:`); fixed while the factory has lanes. */
    laneLabelPrefix: factoryLaneLabelPrefixSchema.optional(),
    /** What a lane's branch starts with (`lane/`); fixed while the factory has lanes. */
    laneBranchPrefix: factoryLaneBranchPrefixSchema.optional(),
    /** The branch "Finish lane" merges a lane into; empty: the "merge into" branch. */
    laneFinishBranch: factoryBaseBranchSchema.optional(),
    /** Whether the factory reads comments on its pull requests (openspec factory-pr-comments). */
    prComments: z.boolean().optional(),
    /** Bot logins whose pull request comments count, besides people with write access. */
    prCommentBots: z.array(z.string().trim().min(1).max(100)).max(MAX_PR_COMMENT_BOTS).optional(),
  })
  .strict();

export type SaveFactorySettingsInput = z.input<typeof saveFactorySettingsInput>;

export interface FactorySettings {
  projectId: string;
  /** Running (true) or paused (false); separate from the mode. */
  enabled: boolean;
  mode: FactoryMode;
  /** The label automatic mode admits; kept (and unused) in manual mode. */
  label: string;
  flowName: string;
  maxConcurrent: number;
  /** Which reviewed changes the factory merges by itself. */
  autoMerge: FactoryAutoMerge;
  /** Globs that make a change high risk, besides the default list. */
  sensitivePaths: string[];
  /** Whether a change's size makes it high risk; off by default. */
  sizeGateEnabled: boolean;
  /** With the size gate on, a change with more counted lines than this is high risk. */
  maxLowRiskLines: number;
  /** Globs whose lines do not count toward a change's size, besides tests, Markdown and the like. */
  sizeIgnoredPaths: string[];
  /** Globs whose files never make a queued run wait for another run working on them. */
  overlapIgnoredPaths: string[];
  /** The largest adjustment a merge approval follows, in lines; 0: only the same change. */
  approvalAdjustMaxLines: number;
  /** Runs inside a flow node at once, per node id; replaces the flow's own limit. */
  stageLimits: Record<string, number>;
  /** Provider / model / effort per agent step id, over the flow's own (openspec factory-flow-step-options). */
  stepOverrides: FactoryStepOverrides;
  /** Provider / model / effort per own stage, over the project's defaults (openspec factory-stage-agents). */
  stageAgents: FactoryStageAgents;
  /**
   * Each own stage's agent as a launch would use it now, with its problem.
   * Absent on answers that do not resolve it.
   */
  stageAgentViews?: FactoryStageAgentView[];
  /** The merge queue's batch size and wait. */
  batch: FactoryBatchSettings;
  /** An issue whose blocker is in flight waits for it, or starts on its branch (openspec factory-integration D10). */
  dependencies: FactoryDependencies;
  /**
   * An issue triage finds too large: `ask` comments the proposed split and
   * waits for a person; `split` opens each part as an issue the factory admits.
   */
  tooBig: FactoryTooBig;
  /** Where the implementer commits an approved spec (`docs/specs`); empty: not committed. */
  commitSpecPath: string;
  /** Whether a run parked for a member's approval of a high-risk change keeps its likely paths. */
  holdPathsAwaitingApproval: boolean;
  /**
   * The branch the factory's pull requests merge into (and its runs start
   * from); empty: the repository's default branch. Flows are still read from
   * the default branch.
   */
  baseBranch: string;
  /**
   * What a label starts with to name a lane (change factory-lanes): an issue
   * labelled `<prefix><name>` runs on the branch `<laneBranchPrefix><name>`.
   */
  laneLabelPrefix: string;
  laneBranchPrefix: string;
  /**
   * The branch a lane's finish pull request merges into ("Finish into");
   * empty: the "merge into" branch. A lane still starts from and syncs with
   * "merge into", so a lane can start from `master` and land on `qa`.
   */
  laneFinishBranch: string;
  /**
   * Whether the factory reads comments on its pull requests, from people with
   * write access and the listed bots (openspec factory-pr-comments); off by default.
   */
  prComments: boolean;
  /** Bot logins whose pull request comments count. */
  prCommentBots: string[];
  /** When pull request comments were turned on: only comments written since are read; null while off. */
  prCommentsSince: string | null;
  /** Why the factory cannot make progress now (e.g. its runner is offline), or null. */
  blockedReason: string | null;
  /** Where each definable setting's effective value came from (`member`, `repository`, or `default`). */
  settingSources?: FactorySettingSources;
  /** Status of `.funny/factory.yaml` on the default branch (presence, commit, validation errors). */
  definition?: FactoryDefinitionStatus;
  /**
   * The incident that pauses the factory's admissions (its repository's base
   * branch is red after a factory merge), or null. Absent on answers that do
   * not look it up.
   */
  incident?: FactoryIncident | null;
  /**
   * The member's provider account usage limit that pauses their factories
   * (openspec factory-account-limit-pause), or null. Absent on answers that
   * do not look it up.
   */
  accountLimit?: FactoryAccountLimitPause | null;
  updatedAt: string;
}

/** An open account-limit pause, as a member sees it. */
export interface FactoryAccountLimitPause {
  /** `probing`: one waiting run is checking whether the limit lifted. */
  state: 'paused' | 'probing';
  /** When the provider said the limit resets (ISO 8601), or null when unknown. */
  resetsAt: string | null;
  /** The provider's limit window (`five_hour`, `seven_day`, …), when known. */
  window: string | null;
  openedAt: string;
}

/** Who put a run on hold, why, when, and from which state. */
export const factoryRunHoldSchema = z.object({
  reason: z.string(),
  userId: z.string(),
  at: z.string(),
  /** The state the run was in; shown, never restored (a release re-triages it). */
  from: z.string(),
});
export type FactoryRunHold = z.infer<typeof factoryRunHoldSchema>;

export interface FactoryRun {
  id: string;
  factoryId: string;
  /** The run's issue; null for a run a schedule or a member started without one. */
  issueNumber: number | null;
  /** The issue's title as the run last read it; null before it did (and for a run without an issue). */
  issueTitle: string | null;
  /** The name of the schedule trigger that started it, as it was then; null otherwise. */
  triggerName: string | null;
  /** The input values its trigger supplied; empty for an issue run. */
  inputs: Record<string, string>;
  /**
   * The branch the run starts from and merges into, decided when it was
   * admitted (change factory-lanes); null before that and on older runs.
   */
  baseBranch: string | null;
  /** The lane it was admitted to (the name after the lane label's prefix), or null. */
  lane: string | null;
  /** The branch its agent pushes and opens its pull request from (`factory/issue-<n>-<id>`). */
  headBranch: string;
  /**
   * The branch its pull request merges into, as the factory last saw it;
   * null without a pull request or when the base is not known (older runs).
   */
  prBase: string | null;
  /** A problem with where its change goes, decided by the server (`factoryRunBranchProblem`), or null. */
  branchProblem: FactoryRunBranchProblem | null;
  prUrl: string | null;
  state: FactoryRunState;
  currentStep: string | null;
  threadIds: string[];
  /**
   * The summed cost in USD of its agent threads, recorded when it ended
   * (openspec factory-outcomes-over-time); null while it runs, when no thread
   * reported a cost, and on older runs. Absent from older servers.
   */
  costUsd?: number | null;
  /**
   * Its merge durability result (openspec factory-outcomes-over-time), or
   * null when it did not merge or was never watched. Absent from older servers.
   */
  mergeCheck?: FactoryMergeCheck | null;
  /** When the row was written: the send time for a sent issue. */
  startedAt: string;
  /** When the run left the queue and its flow could start; null while `requested`. */
  admittedAt: string | null;
  completedAt: string | null;
  /** What started the run: a sent issue, a labelled issue, a schedule, or a member without an issue. */
  source: FactoryRunSource;
  /** The flow the run executes; null on runs from before runs recorded their own. */
  flowName: string | null;
  /** Position in the queue while `requested` (lower goes first). */
  queueOrder: number | null;
  /** Why a `requested` run is not admitted yet, or null. */
  waitReason: FactoryWaitReason | null;
  /**
   * The issues its issue names as blockers only in its text; a notice, kept
   * after admission. Null before it was looked at, absent from older servers.
   */
  unlinkedBlockers?: FactoryUnlinkedBlockers | null;
  /** The flow's step names in order, once its flow started; empty before (and on older runs). */
  flowSteps: string[];
  /** Why the run failed (the flow's error), or null. As stored: read `reason` instead. */
  failureReason: string | null;
  /** Why the run stopped or waits, decoded from what it stored (`decodeFactoryRunReason`), or null. */
  reason: FactoryRunReason | null;
  /** The controls the run offers now, decided by the server from the stored run (`offeredFactoryRunControls`). */
  controls: FactoryRunControl[];
  /**
   * Whether it waits on its open pull request: a merge by a person or GitHub,
   * or its comments acted on (`isFactoryRunInDelivery`, openspec
   * factory-delivery). Decided by the server; the board places by it.
   */
  delivery: boolean;
  /**
   * What the admitted run is waiting for (the merge lane, an approval, CI on
   * the branch the merge updated, GitHub's merge queue), decided by the server
   * (`factoryRunActiveWait`, openspec factory-run-waits); null when
   * nothing applies. Absent from older servers: read as null.
   */
  activeWait?: FactoryRunWait | null;
  /** How integrating the run's pull request went; zeros before its CI was looked at. */
  metrics: FactoryRunMetrics;
  /** The last regression proof of the run's pull request, or null before one ran. */
  regressionProof: FactoryRegressionProof | null;
  /** What triage decided about the issue, or null before it ran (and on older runs). */
  triage: FactoryTriage | null;
  /** The review verdicts of the run's pull request, one per commit, oldest first. */
  reviews: FactoryReviewVerdict[];
  /** The risk class of the pull request's last classified commit, or null before one. */
  risk: FactoryRisk | null;
  /** Where the run's flow came from; null on runs from before runs recorded it. */
  flowSource: FactoryFlowSource | null;
  /** The default-branch commit a repository flow was read at; null for a built-in. */
  flowCommit: string | null;
  /** The server build version a built-in flow ran with; null for a repository flow or older runs. */
  flowBuildVersion: string | null;
  /** The default-branch commit `.funny/factory.yaml` was read at; null when none was used. */
  definitionCommit: string | null;
  /** The options each agent step ran with, in the order the steps started. */
  stepOptions: FactoryStepOptionsRecord[];
  /**
   * The read-only role threads (triage, review) the run started, recorded as
   * each one starts: the run's answers (`triage`, `reviews`) name a thread only
   * once it has answered, so a role still working is found here.
   */
  roleThreads: FactoryRoleThread[];
  /** A member's approval to merge its high-risk head commit, or null. */
  mergeApproval: FactoryMergeApproval | null;
  /** A member's statement that the run is a lint cleanup, or null. */
  riskWaiver: FactoryRiskWaiver | null;
  /** The kind of change a member set, in place of triage's (`runChangeKind`), or null. */
  changeKind: FactoryMemberChangeKind | null;
  /** The spec stage (openspec factory-spec-stage): its thread, latest result and approval; null without one. */
  spec: FactoryRunSpec | null;
  /** Why the run is on hold (`on_hold`), or null. Kept from its last hold otherwise. */
  hold: FactoryRunHold | null;
  /**
   * Each execution of a node of the run's flow, in the order they started
   * (openspec factory-step-timings), from the workflow engine's journal.
   * Absent on answers that do not look it up (only the run lists do).
   */
  stepTimings?: FactoryStepTiming[];
}

/** One execution of a flow node of a run, as the run lists return it. */
export interface FactoryStepTiming {
  /** The flow node (`implement`, `review`, `merge`, …). */
  step: string;
  /** Which iteration of a loop this execution belongs to. */
  visit: string;
  /** 1 for the first try; higher after a retry or a resume. */
  attempt: number;
  status: FactoryStepTimingStatus;
  startedAt: string;
  /** Null while the execution runs. */
  finishedAt: string | null;
}

export type FactoryStepTimingStatus = 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

/** Where a run's flow came from (openspec factory-flow-step-options). */
export type FactoryFlowSource = 'repository' | 'built-in';

const effortLevel = factoryEffortLevelSchema;

/** The options one agent step of a run ran with, as the run stores them. */
export const factoryStepOptionsRecordSchema = z.object({
  /** `<node>`, or `<node>.before_retry` for a retry's fix step. */
  stepId: z.string(),
  threadId: z.string(),
  provider: z.string(),
  model: z.string(),
  /** Null: the provider's own default effort. */
  effort: effortLevel.nullable(),
  permissionMode: z.string(),
  allowedTools: z.array(z.string()).nullable(),
  disallowedTools: z.array(z.string()).nullable(),
  /** `new`: the step ran on a thread of its own instead of the implementing one. */
  thread: z.enum(['continue', 'new']),
  /**
   * The hosts (`host:port`) the sandbox refused the step's commands under its
   * stage's `network.allow` (openspec factory-definition-and-measurement, D3);
   * absent when it refused none.
   */
  refusedHosts: z.array(z.string()).optional(),
});

export type FactoryStepOptionsRecord = z.infer<typeof factoryStepOptionsRecordSchema>;

/** A read-only role thread a run started, as the run stores it. */
export const factoryRoleThreadSchema = z.object({
  role: z.enum(['triage', 'review']),
  threadId: z.string(),
  /** When the run started (or adopted) the thread. */
  startedAt: z.string(),
  /** Resolved provider, model and effort when the role started; omitted on runs from before this was recorded. */
  provider: z.string().optional(),
  model: z.string().optional(),
  effort: effortLevel.nullable().optional(),
});

export type FactoryRoleThread = z.infer<typeof factoryRoleThreadSchema>;

/**
 * The run's implementing thread as it stands: the last thread a step of the
 * run continued, never one a `thread: new` step started (a read-only thread of
 * its own). What a member opens and follows up on to take the run over.
 */
export function implementingThreadOf(
  run: Pick<FactoryRun, 'threadIds' | 'stepOptions'>,
): string | undefined {
  const own = new Set(
    run.stepOptions.filter((step) => step.thread === 'new').map((step) => step.threadId),
  );
  for (let index = run.threadIds.length - 1; index >= 0; index -= 1) {
    const threadId = run.threadIds[index]!;
    if (!own.has(threadId)) return threadId;
  }
  return undefined;
}

/**
 * What a member may set for one agent step of their factory's flow: the
 * provider, model and effort, never the permission mode or tool lists (those
 * stay in the reviewed flow file). Strict, so a client cannot slip one in.
 */
export const factoryStepOverrideSchema = factoryAgentChoiceSchema;

const STEP_ID = /^\S(?:.*\S)?$/;

/** Overrides by step id (`<node>`, `<node>.before_retry`): spaces around one are refused, not trimmed. */
export const factoryStepOverridesSchema = z
  .record(z.string().max(128).regex(STEP_ID), factoryStepOverrideSchema)
  .refine((overrides) => Object.keys(overrides).length <= 50, 'At most 50 step overrides');

export type FactoryStepOverride = z.infer<typeof factoryStepOverrideSchema>;
export type FactoryStepOverrides = z.infer<typeof factoryStepOverridesSchema>;

/**
 * A regression proof as the run stores it (change factory-quality-gates): the
 * changed tests must pass on the head and fail by an assertion on the base.
 */
export const factoryRegressionProofSchema = z.object({
  /** The commit proved. */
  headSha: z.string(),
  verdict: z.enum(['pass', 'fail', 'skipped']),
  /** Why it failed or was skipped, and why the claimed kind of change did not hold, also on a pass. */
  finding: z.string().optional(),
  /**
   * The kind of change it was proved as. `tests` and `cleanup` ran only on the
   * head: they do not show that the tests catch a bug. Absent: `behavior`.
   */
  kind: factoryChangeKindSchema.optional(),
  /** The changed test files that ran. */
  files: z.array(z.string()).optional(),
  /** The commands that ran them. */
  commands: z.array(z.string()).optional(),
  /** The merge-base the tests ran against. */
  baseSha: z.string().optional(),
  /** A pass: the base's failing output (the evidence); a fail: the failing run's. */
  outputTail: z.string().optional(),
  ranAt: z.string(),
  /**
   * The commit the tests ran on, when the proof holds for `headSha` because
   * `headSha` only brought the base branch into it (a merge lane update whose
   * checks passed). Absent on a proof that ran on `headSha` itself.
   */
  carriedFrom: z.string().optional(),
  /**
   * Whether the proof is on GitHub as its commit's check. False: publishing
   * failed and is tried again; absent on proofs stored before it was tracked.
   */
  checkPublished: z.boolean().optional(),
  /**
   * Whether this proof lets its commit merge: a pass, or a skip when the issue
   * needs no regression test. Decided when it is recorded, where the issue's
   * labels are known. Absent on proofs stored before it was: read as
   * `verdict === 'pass'` (`proofLetsMerge`).
   */
  allowsMerge: z.boolean().optional(),
  /** It failed after the implementing agent had a turn to fix an earlier failure. */
  agentTried: z.boolean().optional(),
});

export type FactoryRegressionProof = z.infer<typeof factoryRegressionProofSchema>;

/** Whether a stored proof lets its commit merge; a record from before `allowsMerge` only when it passed. */
export function proofLetsMerge(proof: Pick<FactoryRegressionProof, 'verdict' | 'allowsMerge'>) {
  return proof.allowsMerge ?? proof.verdict === 'pass';
}

/** A run of the caller's factories as the factory view lists it: with its project. */
export interface FactoryQueueRun extends FactoryRun {
  projectId: string;
  /**
   * The other lanes the run's lane conflicts with, from the daily cross-lane
   * check (openspec factory-lanes D7); absent for a run outside a lane or a
   * lane without conflicts.
   */
  laneConflicts?: FactoryLaneConflict[];
}

/**
 * Counters of one run's integration, written as the run goes. They measure
 * how much integrating costs (CI rounds, conflicts, agent fixes) so a factory
 * can be tuned. New counters are added here with a 0 default; stored rows
 * without them read as 0.
 */
export interface FactoryRunMetrics {
  /** `wait_ci` steps that reached a verdict (each one is a CI round). */
  ciRounds: number;
  /** Rounds that ended with failing checks. */
  ciRed: number;
  /** Rounds that ended with the pull request conflicting with its base branch. */
  conflicts: number;
  /** Rounds that ended with checks that could not run (they need a person). */
  ciBlocked: number;
  /** Rounds whose checks did not finish in time. */
  ciTimeouts: number;
  /** Agent follow-ups after the pull request was opened (fix steps). */
  agentFixes: number;
  /** Review verdicts the run got (one per reviewed commit). */
  reviews: number;
  /** Verdicts that sent the change back to the implementing agent. */
  reviewFails: number;
  /** Times `merge` left the run for a person (no review, review failed, high risk, rewritten). */
  mergeHolds: number;
  /** Times `merge` sent the change back (a conflict, or checks failing on the current base). */
  mergeSentBack: number;
  /** `integrate` steps that had to merge the base in (not already up to date). */
  integrateRounds: number;
  /** Integrations whose conflicts were settled without an agent (merge driver, rerere, regenerator). */
  conflictsResolvedWithoutLlm: number;
  /** Integrations whose conflicts went to the implementing agent. */
  conflictsSentToAgent: number;
  /** Integrations where weave was the merge driver on the runner (the rest used git's own). */
  weaveIntegrations: number;
  /**
   * Merge rounds that reached the implementing agent (an integration conflict,
   * or checks failing on the current base); the run waits for a person after two.
   */
  mergeRoundsToAgent: number;
  /** Time spent in merge queue batches, in ms (openspec factory-integration D13). */
  queueWaitMs: number;
  /** The size of the last batch the run was merged or tested in (0: never batched). */
  batchSize: number;
  /** Halves its batches tested apart while bisecting. */
  bisectionRounds: number;
  /** Red batches it was in that turned green on the same tree. */
  ciFlakes: number;
}

export const EMPTY_FACTORY_RUN_METRICS: FactoryRunMetrics = {
  ciRounds: 0,
  ciRed: 0,
  conflicts: 0,
  ciBlocked: 0,
  ciTimeouts: 0,
  agentFixes: 0,
  reviews: 0,
  reviewFails: 0,
  mergeHolds: 0,
  mergeSentBack: 0,
  integrateRounds: 0,
  conflictsResolvedWithoutLlm: 0,
  conflictsSentToAgent: 0,
  weaveIntegrations: 0,
  mergeRoundsToAgent: 0,
  queueWaitMs: 0,
  batchSize: 0,
  bisectionRounds: 0,
  ciFlakes: 0,
};

export type FactoryRunSource = 'manual' | 'label' | 'schedule' | 'run_now';

/**
 * Why a queued issue is not admitted yet: it waits on another one (GitHub's
 * "blocked by" relation; `blockers` are the issue numbers in the same
 * repository that hold it back), or its flow could never merge
 * (`proof-not-configured`, no blockers).
 */
export interface FactoryWaitReason {
  kind:
    | 'blocker-not-sent'
    | 'blocker-in-progress'
    | 'blocker-waiting-merge'
    | 'blocker-failed'
    /** A blocker in another repository: it counts only by its issue state. */
    | 'blocker-other-repo'
    | 'circular'
    | 'blockers-unreadable'
    /** Its flow's merge needs a regression proof and the flow has no proof rules. */
    | 'proof-not-configured'
    /** Its likely paths overlap those of a run in progress (`blockers`: that run's issue). */
    | 'paths-overlap'
    /** As `paths-overlap`, and every such run is parked for a member's approval. */
    | 'paths-awaiting-approval'
    /** Retried or approved while every slot was taken: first in line for the next one. */
    | 'no-free-slot'
    /** The issue carries the labels of two or more lanes (change factory-lanes). */
    | 'lane-ambiguous'
    /** Its lane label names no usable branch, or the lane's branch could not be made. */
    | 'lane-invalid'
    /** A blocker merged into another branch, and that merge is not in this run's base yet. */
    | 'blocker-on-other-branch'
    /** The run's base branch has an open sentinel incident (change factory-lanes, D6). */
    | 'base-incident'
    /** The run's base branch does not exist on GitHub (`detail`: the branch). */
    | 'base-missing'
    /**
     * The enabler's provider account hit its usage limit (openspec
     * factory-account-limit-pause): `detail` is the reset time (ISO 8601), absent when unknown.
     */
    | 'account-limit';
  blockers: number[];
  /** What a lane reason is about: the lanes it matches, or why its lane cannot be used. */
  detail?: string;
}

/** At most this many issues per send. */
export const MAX_ISSUES_PER_SEND = 50;

const issueNumber = z.number().int().positive();

/** A branch a send names: a real name (the settings' empty "repository default" is not one). */
const factorySendBranchSchema = factoryBaseBranchSchema.refine(
  (name) => name !== '',
  'A branch name is required',
);

/**
 * Where the issues of one send run, when the sender chose other branches than
 * the factory's settings (change factory-lanes, D13). It belongs to those
 * issues' runs only: the factory's settings and its other runs do not change.
 */
export const factoryRunRouteSchema = z
  .object({
    /** For an issue that names no lane: the branch its run merges into, and starts from unless `startBranch` names another. */
    baseBranch: factorySendBranchSchema.optional(),
    /**
     * For an issue that names no lane: the branch its run starts from, when it
     * is not the one it merges into. The pull request then also carries what
     * this branch has and the merge branch lacks. A lane's issue ignores it.
     */
    startBranch: factorySendBranchSchema.optional(),
    /**
     * For an issue of the lane `name`, when this send's run is the one that
     * makes the lane: the branch the lane starts from and syncs with, and the
     * one "Finish lane" merges it into. A lane that exists keeps its own.
     */
    /**
     * An issue of this send whose blocker is in flight: wait for it, or start
     * on its branch (openspec factory-integration, D10). Absent: the factory's
     * `dependencies` setting.
     */
    dependencies: z.enum(['wait', 'stack']).optional(),
    lane: z
      .object({
        name: z.string().trim().toLowerCase().min(1).max(128),
        baseBranch: factorySendBranchSchema.optional(),
        finishBranch: factorySendBranchSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type FactoryRunRoute = z.infer<typeof factoryRunRouteSchema>;

/** Send chosen issues of the project's repository to the caller's own factory. */
export const submitFactoryIssuesInput = z
  .object({
    projectId,
    issueNumbers: z.array(issueNumber).min(1).max(MAX_ISSUES_PER_SEND),
    flowName,
    route: factoryRunRouteSchema.optional(),
  })
  .strict();

export type SubmitFactoryIssuesInput = z.input<typeof submitFactoryIssuesInput>;

/** Why one issue of a send was not queued. */
export type FactorySubmitRefusal =
  | 'not-found'
  | 'closed'
  | 'pull-request'
  | 'already-in-factory'
  /** The permanent issue of an automation: its work is in its sub-issues. */
  | 'automation-parent'
  | 'unreadable';

export interface FactorySubmitResult {
  /** The queued issues, in queue order. */
  accepted: number[];
  refused: Array<{ issue: number; reason: FactorySubmitRefusal; message: string }>;
}

/** A flow a send may pick. */
export interface FactoryFlowOption {
  name: string;
  source: 'built-in' | 'repository';
}

/** One flow of the caller's factory, by name (its YAML). */
export const factoryFlowInput = z.object({ projectId, flowName }).strict();

/**
 * The YAML a flow runs: the repository's copy on its default branch, or the
 * built-in of that name, as the factory would load it.
 */
export interface FactoryFlowDefinition {
  name: string;
  source: FactoryFlowOption['source'];
  /** The file in the repository (`.funny/workflows/<name>.yaml`); null for a built-in. */
  path: string | null;
  yaml: string;
  /**
   * True when the flow has a `review` step that resolves to the same provider
   * and model as its implementing agent (both left to the default count as the
   * same): the reviewer then tends to miss what the implementer missed. Absent
   * when the flow has no review step or cannot be parsed.
   */
  reviewerSameAsImplementer?: boolean;
}

/** Why a flow cannot run as a factory flow: the step and field the factory refused. */
export interface FactoryFlowProblem {
  /** The agent step (`<node>`, `<node>.before_retry`), `defaults`, or `flow` for a load error. */
  step: string;
  field: string;
  message: string;
}

/** One agent step of a validated flow, with the options a run would give it now. */
export interface FactoryFlowAgentStep {
  stepId: string;
  provider: string;
  model: string;
  effort: FactoryStepOptionsRecord['effort'];
  permissionMode: string;
  allowedTools: string[] | null;
  disallowedTools: string[] | null;
  /** `continue`: on the implementing thread; `new`: a read-only thread of its own. */
  thread: FactoryStepOptionsRecord['thread'];
  /** Whether a factory step override changed it. */
  overridden: boolean;
}

/**
 * Validate flow's answer (openspec factory-flow-step-options, D8): the flow as
 * an admitted run would load it now, or why it cannot run. Nothing is started.
 */
/**
 * How a repository's merges go through the factory's merge queue (openspec
 * factory-integration D12): in batches, one at a time (and why), or through
 * GitHub's own merge queue. Each reason says what to change.
 */
export interface FactoryReadiness {
  mode: 'batches' | 'serial' | 'host-queue';
  /** Whether CI runs on pushes to `factory/queue/**`; null when the workflows cannot be read. */
  queueCi: boolean | null;
  /** Whether the base branch requires GitHub's merge queue; null when unknown. */
  mergeQueueRequired: boolean | null;
  /** Whether pull requests must be up to date with the base; null when it cannot be read. */
  upToDateRequired: boolean | null;
  /**
   * The merge driver the enabler's runner used at the factory's last
   * integration: `weave` (structural) or `git` (git's own); null before one.
   */
  mergeDriver: 'weave' | 'git' | null;
  /** The median time CI took on the queue's branches (its last batches), in ms; null before one. */
  medianCiMs: number | null;
  /** How long the queue waits for a batch to fill, in ms. */
  batchWaitMs: number;
  /** Why it is not batching, each with what to change. */
  reasons: string[];
  /** What would make it merge faster or with fewer agent rounds; never blocks a batch. */
  advice: string[];
}

/** The issue opened to add the merge queue's CI trigger, and whether the factory queued it (D12). */
export interface FactoryQueueCiProposal {
  issueNumber: number;
  url: string;
  /** False when the issue was opened but the factory did not take it (the reason says why). */
  queued: boolean;
  reason?: string;
}

export type FactoryFlowValidation =
  | { ok: false; message: string; problems: FactoryFlowProblem[] }
  | {
      ok: true;
      name: string;
      source: FactoryFlowSource;
      /** The default-branch commit a repository flow was read at; null for a built-in. */
      commit: string | null;
      /** The flow can merge: a proof rule, the `merge` opt-out, or no `merge` step. */
      proofReady: boolean;
      /** Every node in declaration order, by kind (`spawn_agent`, `wait_ci`, …). */
      steps: Array<{ id: string; kind: string }>;
      /** Every agent step, a retry's fix step included, with its resolved options. */
      agentSteps: FactoryFlowAgentStep[];
      /** Step overrides of the factory that name no agent step of this flow. */
      unusedOverrides: string[];
      /** Things that run but cost: a model change on a continuing thread replays its context. */
      warnings: string[];
    };

import type { FactoryLaneConflict } from './factory-lanes.js';
import type { FactoryFlowInput } from './factory-triggers.js';

export * from './factory-triggers.js';

/**
 * Whether a flow can run without an issue, and what a member has to type to
 * start it: the "Run a flow" dialog and the trigger form read this.
 */
export interface FactoryIssuelessFlow {
  /** The inputs the flow declares and the factory does not supply itself. */
  inputs: FactoryFlowInput[];
  /** Why it cannot run without an issue (a step that needs one); empty when it can. */
  problems: FactoryFlowProblem[];
}

/** The open blockers of some issues (the send bar's warning). */
export const factoryBlockersInput = z
  .object({ projectId, issueNumbers: z.array(issueNumber).min(1).max(MAX_ISSUES_PER_SEND) })
  .strict();

export interface FactoryIssueBlockers {
  issue: number;
  /** Open blockers in the same repository, and whether the caller's factory has a run for each. */
  blockers: Array<{ issue: number; inFactory: boolean }>;
}

/** What "Clear queue" / "Stop all" did. */
export interface FactoryQueueClearResult {
  /** Waiting issues removed from the queue. */
  cleared: number;
  /** Runs in progress that were stopped (`stopAll` only). */
  stopped: number;
}

/**
 * Role results (change factory-agent-roles, D2): what a read-only factory
 * agent ends with, as one fenced `json` block the server validates. Unknown
 * fields are dropped; the bounds keep a verdict small enough to store and post.
 */
export const factoryFindingSeverity = z.enum(['critical', 'high', 'medium', 'low']);
export type FactoryFindingSeverity = z.infer<typeof factoryFindingSeverity>;

export const factoryReviewFindingSchema = z.object({
  severity: factoryFindingSeverity,
  /** One line saying what is wrong. */
  title: z.string().trim().min(1).max(300),
  detail: z.string().max(4000).optional(),
  /** The file the finding is about, relative to the repository root. */
  path: z.string().max(500).optional(),
  line: z.number().int().positive().optional(),
  /**
   * The review axis it belongs to: `spec` (does the change do what the issue
   * asks, correctly), `standards` (does it follow the repository's written
   * standards) or `defects` (bugs and security problems the change introduces,
   * whatever the issue says). Absent in reviews from before the axes.
   */
  axis: z.enum(['spec', 'standards', 'defects']).optional(),
  /** For a `standards` finding: the written rule it breaks (`<file>: <rule>`). Absent: a code smell. */
  rule: z.string().trim().min(1).max(500).optional(),
});
export type FactoryReviewFinding = z.infer<typeof factoryReviewFindingSchema>;

/** What shows that a criterion is met (openspec factory-acceptance-evidence, D3). */
export const factoryCriterionEvidenceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('test'),
    path: z.string().trim().min(1).max(500),
    name: z.string().trim().min(1).max(500),
  }),
  z.object({
    kind: z.literal('code'),
    path: z.string().trim().min(1).max(500),
    line: z.number().int().positive(),
  }),
  z.object({ kind: z.literal('check'), name: z.string().trim().min(1).max(200) }),
]);
export type FactoryCriterionEvidence = z.infer<typeof factoryCriterionEvidenceSchema>;

/**
 * The reviewer's answer to one acceptance criterion, by the id the server gave
 * it: `C0` is the issue's own problem, `C1`… the contract's. `unverified`:
 * nothing in the commit shows it either way.
 */
export const factoryCriterionAnswerSchema = z
  .object({
    id: z.string().trim().min(1).max(10),
    status: z.enum(['met', 'not_met', 'unverified']),
    evidence: factoryCriterionEvidenceSchema.optional(),
    note: z.string().trim().max(1000).optional(),
    /** The criterion, as the run's contract states it. Set by the server. */
    text: z.string().max(500).optional(),
  })
  .refine((answer) => answer.status !== 'met' || answer.evidence !== undefined, {
    path: ['evidence'],
    message: 'a met criterion must name its evidence',
  })
  .refine((answer) => answer.status === 'met' || Boolean(answer.note), {
    path: ['note'],
    message: 'a criterion that is not met or unverified must say why',
  });
export type FactoryCriterionAnswer = z.infer<typeof factoryCriterionAnswerSchema>;

/** The reviewer's verdict on one commit of the run's pull request. */
export const factoryReviewResultSchema = z.object({
  /**
   * The commit judged: the verdict holds for no other one. The reader refuses
   * a result whose commit is not the one the server asked about.
   */
  sha: z.string().trim().min(1).max(64),
  verdict: z.enum(['pass', 'fail']),
  summary: z.string().max(4000).optional(),
  findings: z.array(factoryReviewFindingSchema).max(50).default([]),
  /**
   * For a run with an approved spec: every item of its validation checklist,
   * met or not (openspec factory-spec-stage). An unmet item counts as a
   * `high` finding; the reader refuses a result that leaves one out.
   */
  checklist: z.array(factoryChecklistAnswerSchema).max(20).optional(),
  /**
   * The acceptance criteria, answered with evidence. Absent on a verdict from
   * before they were; the reader refuses a new result that leaves one out.
   */
  criteria: z.array(factoryCriterionAnswerSchema).max(40).optional(),
});
export type FactoryReviewResult = z.infer<typeof factoryReviewResultSchema>;

/** The findings that send a change back to the implementer. */
export function blockingReviewFindings(result: FactoryReviewResult): FactoryReviewFinding[] {
  return result.findings.filter(
    (finding) =>
      (finding.severity === 'critical' || finding.severity === 'high') && !isCodeSmell(finding),
  );
}

/**
 * A `standards` finding that cites no written rule of the repository: a code
 * smell, a judgement call that never blocks, whatever severity it was given.
 */
export function isCodeSmell(finding: FactoryReviewFinding): boolean {
  return finding.axis === 'standards' && !finding.rule;
}

/**
 * Whether a review lets the change go on: a `pass`, or a `fail` whose findings
 * are all below `high` (a pass with comments). A `fail` that lists no finding
 * blocks: the reviewer said no without saying why.
 */
export function reviewAllowsMerge(result: FactoryReviewResult): boolean {
  if (result.verdict === 'pass') return true;
  return result.findings.length > 0 && blockingReviewFindings(result).length === 0;
}

/** A review verdict as the run stores it: the validated result, and where it came from. */
export const factoryReviewVerdictSchema = factoryReviewResultSchema.extend({
  /** The reviewer's thread. */
  threadId: z.string().optional(),
  /**
   * The reviewed commit this verdict was carried from: `sha` is a merge of it
   * with the base branch (update-branch), so the pull request's own change is
   * the one that was reviewed.
   */
  carriedFrom: z.string().optional(),
  reviewedAt: z.string(),
  /** Whether the verdict is on the pull request as a review comment. */
  published: z.boolean().optional(),
  /**
   * Whether the `funny/review` status is on the commit. False while the App's
   * installation has not accepted `statuses: write`.
   */
  statusPublished: z.boolean().optional(),
});
export type FactoryReviewVerdict = z.infer<typeof factoryReviewVerdictSchema>;

/** At most this many verdicts are kept per run (the newest). */
export const MAX_STORED_REVIEWS = 20;

/**
 * The risk class of one commit of the run's pull request, decided by the
 * server from the diff. No agent result changes it.
 */
export const factoryRiskSchema = z.object({
  headSha: z.string(),
  level: z.enum(['low', 'high']),
  /** Why it is high, in the order found; empty for low. */
  reasons: z.array(z.string()),
  /** Lines the change adds and removes (the merge queue's order, openspec factory-integration D11). */
  changedLines: z.number().int().nonnegative().optional(),
  /** The paths it changes, at most 300 (batches prefer members with disjoint paths, D11). */
  paths: z.array(z.string()).max(300).optional(),
  /**
   * What each reason is about, without its numbers (`size`, `sensitive:<path>`,
   * `finding:<kind>:<path>`, `contract:<hash>`): a merge approval follows an
   * adjustment only to a commit with no key the approved one lacked. Absent on
   * a classification stored before the keys existed.
   */
  keys: z.array(z.string()).optional(),
  /**
   * The reasons a member's waiver set aside for this commit (a verified lint
   * cleanup): they would have made it high risk. Absent when nothing was waived.
   */
  waived: z.array(z.string()).optional(),
});
export type FactoryRisk = z.infer<typeof factoryRiskSchema>;

/**
 * Triage (change factory-agent-roles, D4): a read-only agent reads the issue
 * and answers whether it can be worked unattended. `ready` carries the run's
 * contract; the other answers carry what to ask on the issue.
 */

/**
 * The lint rules whose fix moves or reorders code without changing what it
 * does: splitting a long function or file, flattening nesting, sorting
 * imports. A cleanup of any other rule (types, validation, React effects,
 * styles) can change behavior, so it is classed like any change: the reviewer
 * of #484 found a validation boundary that a type rule's fix had narrowed.
 * Names are the linter's, `plugin/rule`; a bare name is an `eslint/` rule.
 */
export const BEHAVIOR_NEUTRAL_LINT_RULES: readonly string[] = [
  'eslint/max-lines',
  'eslint/max-lines-per-function',
  'eslint/max-statements',
  'eslint/max-depth',
  'eslint/max-nested-callbacks',
  'eslint/sort-imports',
];

/** A rule as the linter may print it (`max-lines`, `eslint(max-lines)`), as `plugin/rule`. */
export function normalizeLintRule(rule: string): string {
  const name = rule.trim().toLowerCase();
  const call = /^([\w@.-]+)\(([\w-]+)\)$/.exec(name);
  if (call) return `${call[1]}/${call[2]}`;
  return name.includes('/') ? name : `eslint/${name}`;
}

/**
 * Triage's proposal holds: it classed the run as a lint cleanup and named
 * only rules whose fix cannot change behavior. Naming none, or any other
 * rule, is not a lint cleanup for the factory.
 */
export function isBehaviorNeutralLintCleanup(contract: FactoryContract | null): boolean {
  if (contract?.lintCleanup !== true) return false;
  const rules = contract.lintRules ?? [];
  return (
    rules.length > 0 &&
    rules.every((rule) => BEHAVIOR_NEUTRAL_LINT_RULES.includes(normalizeLintRule(rule)))
  );
}

/**
 * Who classes a run as a lint cleanup: triage, when its proposal holds
 * (`isBehaviorNeutralLintCleanup`) and no member said otherwise. Null when
 * the run is not one.
 */
export function lintCleanupSource(run: {
  triage: FactoryTriage | null;
  riskWaiver: FactoryRiskWaiver | null;
}): 'triage' | null {
  if (run.riskWaiver?.kind === 'not-lint-cleanup') return null;
  return isBehaviorNeutralLintCleanup(contractOf(run)) ? 'triage' : null;
}

/**
 * Triage classed the run as a lint cleanup and a member said it is not one:
 * the member can take that back.
 */
export function lintCleanupVetoed(run: {
  triage: FactoryTriage | null;
  riskWaiver: FactoryRiskWaiver | null;
}): boolean {
  return (
    run.riskWaiver?.kind === 'not-lint-cleanup' && isBehaviorNeutralLintCleanup(contractOf(run))
  );
}

/**
 * The sentinel (change factory-agent-roles, D10): a read-only agent that looks
 * at a base branch gone red after factory merges and names the merge that
 * broke it, or says it cannot.
 */
export const factorySentinelResultSchema = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('revert'),
    /** The number of the pull request whose merge broke the base branch. */
    culprit: z.number().int().positive(),
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    /**
     * `escalate`: a person must look; `unknown`: no merge can be named;
     * `unrelated`: the failure comes from a change that is none of the
     * factory's merges, so the incident closes and the factory goes on.
     */
    decision: z.enum(['escalate', 'unknown', 'unrelated']),
    reason: z.string().trim().min(1).max(2000),
  }),
]);
export type FactorySentinelResult = z.infer<typeof factorySentinelResultSchema>;

/** A factory merge the sentinel may name. */
export type FactoryApprovalRequestState = 'pending' | 'approved' | 'declined' | 'expired';
export type FactoryApprovalRequestKind = 'merge' | 'spec';

/**
 * An agent's request that the member approve merging a held high-risk change
 * (openspec factory-agent-tools). It carries no text: what the member is shown
 * comes from the run. `sha` is the commit the run was held on when the agent
 * asked; the request expires when the run is held on another one.
 */
export interface FactoryApprovalRequest {
  id: string;
  runId: string;
  projectId: string;
  /** The thread whose agent asked. */
  threadId: string;
  /** `merge`: a held high-risk commit (`sha`); `spec`: a spec draft (`revision`). */
  kind: FactoryApprovalRequestKind;
  /** The commit, for a merge request; empty for a spec request. */
  sha: string;
  /** The draft's revision, for a spec request; null otherwise. */
  specRevision: number | null;
  state: FactoryApprovalRequestState;
  createdAt: string;
  resolvedAt: string | null;
}

/** Declining one request of the caller's factory. */
export const factoryApprovalRequestInput = z
  .object({ projectId, requestId: z.string().min(1) })
  .strict();

export * from './factory-lanes.js';

export const factoryLaneInput = z
  .object({ projectId, name: z.string().trim().min(1).max(128) })
  .strict();

export * from './factory-flow-setup.js';

export const factoryIncidentCandidateSchema = z.object({
  issueNumber: z.number().int(),
  prUrl: z.string(),
  mergedAt: z.string(),
  /** The run's enabler: who is told. */
  userId: z.string(),
  /** The commit the merge made on the base branch, when GitHub said (absent on older incidents). */
  mergeSha: z.string().optional(),
});
export type FactoryIncidentCandidate = z.infer<typeof factoryIncidentCandidateSchema>;

/** What an incident ended up with. */
export const factoryIncidentResultSchema = z.object({
  decision: z.enum(['revert', 'escalate', 'unknown', 'unrelated']),
  reason: z.string(),
  /** The pull request named as the cause (`revert`). */
  culpritPrUrl: z.string().optional(),
  /** The pull request that reverts it, when GitHub could open one. */
  revertPrUrl: z.string().optional(),
});
export type FactoryIncidentResult = z.infer<typeof factoryIncidentResultSchema>;

export type FactoryIncidentState = 'open' | 'investigating' | 'reported' | 'closed';

/** A base branch that turned red after a factory merge: admissions are paused on the repository. */
export interface FactoryIncident {
  id: string;
  /** `owner/name`. */
  repo: string;
  baseBranch: string;
  state: FactoryIncidentState;
  /** The red commit of the base branch. */
  redSha: string;
  openedAt: string;
  closedAt: string | null;
  /** The merges that may have broken the branch (whose they are stays on the server). */
  candidates: Array<Omit<FactoryIncidentCandidate, 'userId'>>;
  result: FactoryIncidentResult | null;
}

const RISK_HINT_PREFIX = 'the contract names a risk: ';
/** How much of a contract's risk note a risk reason keeps. */
const MAX_RISK_HINT_CHARS = 200;

/** `text` cut at a word to fit `max` characters, ending with an ellipsis. */
function cutAtWord(text: string, max: number): string {
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The risk reason for a contract's risk note: cut at a word with an ellipsis when too long. */
export function contractRiskReason(hint: string): string {
  const shown = hint.length <= MAX_RISK_HINT_CHARS ? hint : cutAtWord(hint, MAX_RISK_HINT_CHARS);
  return `${RISK_HINT_PREFIX}${shown}`;
}

/**
 * A stored risk reason as shown. Runs classified before notes were cut at a
 * word hold one cut mid-word at exactly the limit, with no ellipsis.
 */
export function displayRiskReason(reason: string): string {
  if (!reason.startsWith(RISK_HINT_PREFIX)) return reason;
  const hint = reason.slice(RISK_HINT_PREFIX.length);
  if (hint.length !== MAX_RISK_HINT_CHARS || hint.endsWith('…')) return reason;
  return `${RISK_HINT_PREFIX}${cutAtWord(hint, MAX_RISK_HINT_CHARS)}`;
}
