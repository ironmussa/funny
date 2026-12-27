/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The run record capability (openspec factory-step-capabilities, D2): what a
 * step reads of its run as the attempt found it, and how it writes the run.
 */

import type {
  FactoryApprovalGap,
  FactoryApprovalMove,
  FactoryMergeApproval,
  FactoryReviewVerdict,
  FactoryRoleThread,
  FactoryRunMetrics,
  FactorySpec,
  FactoryTriage,
} from '@funny/shared/contracts/factory';

import type { RoleAgent } from '../../role-runner/index.js';
import type {
  FactoryRunScope,
  FactoryRunStage,
  GateDecision,
  GateEvent,
  RegressionProofRecord,
  UpdateRunInput,
} from '../../runs/index.js';
import type { StepOptionsEntry } from '../factory-action-provider/shared.js';
import type { ApprovalMove } from '../factory-approval-carry.js';

/** The run as the attempt read it when it started (a resumed run carries its earlier progress). */
export interface RunSnapshot {
  /** Thread ids the run's agent steps already started, in order. */
  threadIds: readonly string[];
  /** The run's pull request, when an earlier attempt found it. */
  prUrl: string | null;
  /** The run's integration counters so far; null: none yet. */
  metrics: FactoryRunMetrics | null;
  /** The review verdicts the run already has. */
  reviews: readonly FactoryReviewVerdict[];
  /** The regression proof the run already has. */
  regressionProof: RegressionProofRecord | null;
  /** What the run already stores of its triage. */
  triage: FactoryTriage | null;
  /** When the run was admitted: role threads from before are not this run's. Null: unknown. */
  admittedAt: string | null;
  /** Set when the run was interrupted while starting its next agent thread. */
  launchStartedAt: string | null;
  /** The validation checklist of the run's approved spec; empty without one. */
  specValidation: readonly string[];
  /** The run's approved spec; null without one. */
  approvedSpec: FactorySpec | null;
}

/** A member's merge approval of the run, read and moved on the run's row. */
export interface RunApprovals {
  /** Whether a member approved merging `sha` although it is high risk, read now. */
  approved(sha: string): Promise<boolean>;
  /** The member's merge approval the run has now, of whatever commit. */
  current(): Promise<FactoryMergeApproval | null>;
  /** Move the approval of `from` to `to`; true when it moved. */
  carry(
    from: string,
    to: string,
    move?: Pick<FactoryApprovalMove, 'kind' | 'lines' | 'files' | 'baseFiles'>,
  ): Promise<boolean>;
  /** Record on the approval of `approved` why it does not cover a later commit. */
  noteGap(approved: string, gap: FactoryApprovalGap): Promise<void>;
  /** An approval moved to another commit: record it for the member who approved. */
  moved(move: ApprovalMove): Promise<void>;
}

/** The run's row, as a step reads and writes it. */
export interface RunRecord {
  scope: FactoryRunScope;
  stored: RunSnapshot;
  /** Replay agent steps by call order from `stored.threadIds` (the run has no journal rows). */
  legacyReplay: boolean;
  /** Write the run's progress; ignored once the run is terminal (e.g. stopped). */
  write(input: UpdateRunInput): Promise<void>;
  /**
   * Move the run into its review or merge step (a compare-and-set on the stored
   * state): null once it moved, else why not, and the step ends with that.
   */
  enterStage(stage: FactoryRunStage): Promise<string | null>;
  /** Record the options a step ran with, once it has its thread. */
  noteStepOptions(entry: StepOptionsEntry): Promise<void>;
  /** Add the hosts the sandbox refused to the step's recorded options (its newest on `threadId`). */
  noteRefusedHosts(stepId: string, threadId: string, hosts: readonly string[]): Promise<void>;
  /** Record a role thread as soon as it starts or is adopted; a thread already recorded is not added twice. */
  noteRoleThread(
    role: FactoryRoleThread['role'],
    threadId: string,
    agent?: RoleAgent,
  ): Promise<void>;
  approval: RunApprovals;
  /**
   * What a gate decided on the run, and what got the run past a held gate
   * (openspec factory-gate-outcomes). Never fails the step: a write error is logged.
   */
  gates: RunGateOutcomes;
}

/** The run's gate outcome records, written by the factory's one writer. */
export interface RunGateOutcomes {
  decided(decision: Omit<GateDecision, 'runId' | 'factoryId'>): Promise<void>;
  resolved(event: GateEvent): Promise<void>;
}
