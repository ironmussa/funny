import type {
  AutomationCheck,
  AutomationIssues,
  AutomationPlace,
  AutomationRunFailure,
} from '../contracts/automations.js';
import type { FactoryRunReason, FactoryRunState } from '../contracts/factory-run-vocabulary.js';
import type { AgentModel } from '../models.js';
import type { AgentProvider, EffortLevel, PermissionMode, ThreadMode } from '../primitives.js';
import type { AutomationSource } from './funny-config.js';
import type { Thread } from './thread.js';

// ─── Automations ────────────────────────────────────────

// Cron expression string — e.g. "0 9 * * *" (daily at 9am)
export type AutomationSchedule = string;
export type RunTriageStatus = 'pending' | 'reviewed' | 'dismissed';

export interface Automation {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  provider: AgentProvider;
  model: AgentModel;
  /** Reasoning effort for runs; absent: the model's default. */
  effort?: EffortLevel;
  mode: ThreadMode;
  permissionMode: PermissionMode;
  baseBranch?: string;
  /** The command that looks for findings before the agent starts; absent: none. */
  check?: AutomationCheck;
  /** The issues its findings open; absent: none. */
  issues?: AutomationIssues;
  /** Where its runs work. */
  runsIn: AutomationPlace;
  enabled: boolean;
  maxRunHistory: number;
  lastRunAt?: string;
  nextRunAt?: string;
  /** `repo`: defined by a file of the repository, so its fields are changed there. */
  source?: AutomationSource;
  /** The pull request that saves it to the repository, until its file is merged. */
  pendingPullRequest?: string;
  createdAt: string;
  updatedAt: string;
}

/** Where an issue is in its owner's factory: its newest run there. */
export interface AutomationIssueFactoryRun {
  state: FactoryRunState;
  /** Why it stopped or waits, or null. */
  reason: FactoryRunReason | null;
  /** Whether it waits on its open pull request (`isFactoryRunInDelivery`). */
  delivery: boolean;
}

export interface AutomationRunIssue {
  number: number;
  url: string;
  findings: number;
  /** The short ids its agent named those findings by. */
  findingIds: string[];
  /** Null: never sent to the factory. Absent: not known (a server from before this field). */
  factory?: AutomationIssueFactoryRun | null;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  /** Absent when no agent was started: its check gave nothing new, or it could not run. */
  threadId?: string;
  /** `checking`: the automation's check command runs, before any agent. */
  status: 'checking' | 'running' | 'completed' | 'failed' | 'archived';
  triageStatus: RunTriageStatus;
  hasFindings?: boolean;
  summary?: string;
  /** Why it failed; absent also for a run that failed before this was stored. */
  failure?: AutomationRunFailure;
  /** It failed to open its issues, and some of its findings still wait for one. */
  canRetryIssues?: boolean;
  /** For a failed run: the newest later run of its automation that completed. */
  solvedBy?: { runId: string; completedAt: string };
  /** The issues opened for its findings, with how many each one covers. */
  issues?: AutomationRunIssue[];
  /** The findings its agent said need nothing, and why. */
  dismissed?: { id: string; finding: string; reason: string }[];
  startedAt: string;
  completedAt?: string;
}

// Request bodies are the contract's input schemas, so they match what the server accepts.
export type { CreateAutomationRequest, UpdateAutomationRequest } from '../contracts/automations.js';

/**
 * The thread fields an inbox item carries: enough to list it and open it, and
 * when it ended, which says whether the user has read it (the run ends after it).
 */
export type InboxThread = Pick<
  Thread,
  'id' | 'projectId' | 'title' | 'status' | 'isScratch' | 'completedAt'
>;

/**
 * The automation fields an inbox item carries. Its prompt stays out: every run
 * repeats its automation, and prompts were almost half of the inbox's size.
 */
export type InboxAutomation = Pick<Automation, 'id' | 'projectId' | 'name' | 'issues'>;

export interface InboxItem {
  run: AutomationRun;
  automation: InboxAutomation;
  /** Absent for a run that failed before it had a thread. */
  thread?: InboxThread;
}
