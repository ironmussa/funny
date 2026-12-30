/**
 * Automation input schemas: the `automations` tRPC procedures validate with
 * them, and the client's request types come from them.
 */

import { z } from 'zod';

const required = 'Missing required fields: projectId, name, prompt, schedule';

/**
 * A check: a command that looks for problems before the automation's agent
 * starts (openspec repo-automations, D1-D3). Each line it prints is a finding.
 * The names are the ones of the automation's file in a repository.
 */
export const automationCheck = z
  .object({
    command: z.string().trim().min(1, 'The check needs a command').max(4_000),
    /** The exit codes of a check that worked: many tools exit 1 when they find something. */
    findings_exit_codes: z.array(z.number().int().min(0).max(255)).min(1).max(20).default([0]),
    timeout_minutes: z.number().int().min(1).max(60).default(10),
  })
  .strict();

export type AutomationCheck = z.output<typeof automationCheck>;

/**
 * What an automation does with its check's findings beside its summary: open
 * issues in the project's repository (openspec repo-automations, D7). Absent:
 * none. `grouped` hangs them from one permanent issue.
 */
export const automationIssues = z
  .object({
    mode: z.enum(['grouped', 'separate']),
    /** Put on every issue it opens. */
    label: z.string().trim().min(1).max(50).optional(),
    /** The most issues it may have open at once (see `openIssueLimit`). */
    max_open: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export type AutomationIssues = z.output<typeof automationIssues>;

/** Open issues a grouped automation may have when it does not say. */
export const DEFAULT_MAX_OPEN_ISSUES = 5;

/** The most issues an automation may have open at once, or null for no limit. */
export function openIssueLimit({ mode, max_open }: AutomationIssues): number | null {
  return max_open ?? (mode === 'grouped' ? DEFAULT_MAX_OPEN_ISSUES : null);
}

/** GitHub takes 65,536 characters; funny's own lines need some of them. */
const MAX_ISSUE_BODY_CHARS = 60_000;

/**
 * Where the runs of an automation work (openspec automation-workspace, D1): a
 * new worktree on its owner's machine, or a new sandbox of theirs.
 */
export const automationPlace = z.enum(['worktree', 'sandbox']);
export type AutomationPlace = z.output<typeof automationPlace>;
export const DEFAULT_AUTOMATION_PLACE: AutomationPlace = 'worktree';

/** A line of a check that is JSON: the finding's id and whatever else the check measures. */
export const automationFindingLine = z.object({ id: z.string().min(1) }).catchall(z.json());

const shortFindingId = z.string().min(1).max(100);

/**
 * What an automation's agent answers about its findings, in the last json block
 * of its final message: the server opens the issues, and the conversation shows
 * the block as a card. A finding is named by its short id.
 */
export const automationIssueAnswer = z.object({
  issues: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(256),
        body: z.string().trim().min(1).max(MAX_ISSUE_BODY_CHARS),
        findings: z.array(shortFindingId).min(1),
      }),
    )
    .default([]),
  dismissed: z
    .array(z.object({ finding: shortFindingId, reason: z.string().trim().min(1) }))
    .default([]),
});

export type AutomationIssueAnswer = z.output<typeof automationIssueAnswer>;

/** The folder of a repository whose files each define an automation (D1, D8). */
export const REPO_AUTOMATIONS_DIR = '.funny/automations';

/** What names an automation of a repository, for good: written in its file. */
export const repoAutomationId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,63}$/,
    'must be up to 64 lower-case letters, digits and dashes, and start with a letter or a digit',
  );

/** A path inside the repository, from its root. */
const repoPath = z
  .string()
  .max(300)
  .regex(/^[\w.-]+(\/[\w.-]+)*$/, 'must be a path from the root of the repository')
  .refine(
    (path) => !path.split('/').some((part) => part === '.' || part === '..'),
    'must not leave the repository',
  );

/**
 * A file of `.funny/automations/` (openspec repo-automations, D1). An unknown
 * field is refused, so a typo or a permission mode is not silently dropped.
 */
export const repoAutomationFile = z
  .object({
    id: repoAutomationId,
    name: z.string().trim().min(1).max(200),
    schedule: z.string().trim().min(1).max(200),
    prompt: z.string().trim().min(1).optional(),
    /** Instead of `prompt`: a file under `.funny/` that holds it. */
    prompt_file: repoPath.startsWith('.funny/', 'must be under .funny/').optional(),
    /** The folder of a skill in the repository, which the agent follows. */
    skill: repoPath.optional(),
    check: automationCheck.optional(),
    issues: automationIssues.optional(),
    runs_in: automationPlace.optional(),
    provider: z.string().min(1).max(50).optional(),
    model: z.string().min(1).max(200).optional(),
    effort: z.string().min(1).max(50).optional(),
  })
  .strict()
  .refine((file) => (file.prompt === undefined) !== (file.prompt_file === undefined), {
    message: 'needs either prompt or prompt_file, and not both',
  })
  .refine((file) => !file.issues || file.check, {
    path: ['issues'],
    message: 'need a check: they are opened for its findings',
  });

export type RepoAutomationFile = z.output<typeof repoAutomationFile>;

/** An automation the repository defines, as a member of the project sees it. */
export interface RepoAutomation {
  id: string;
  path: string;
  /** The file on the host. */
  url?: string;
  /** Why the file is not valid now. What is in force is the last valid definition. */
  error?: string;
  /** Its file is gone from the default branch: it can no longer be turned on. */
  removed: boolean;
  /** Absent while the file has never been valid. */
  definition?: Omit<RepoAutomationFile, 'prompt' | 'prompt_file'> & { prompt: string };
  /** Names the check and the place shown: turning on, or approving, sends it back. */
  checkVersion: string;
  enabled: boolean;
  /** Who has it on, or had it on last. */
  owner?: { name: string; isYou: boolean };
  /** The caller's automation: absent unless they are the owner. */
  automationId?: string;
  /** It is on, but its check or its place changed: it does not run until its owner approves it. */
  awaitsApproval: boolean;
  /** The check its owner approved last, when it awaits approval; null: it had none. */
  approvedCheck?: AutomationCheck | null;
  /** Where its owner approved last that it runs, when it awaits approval. */
  approvedPlace?: AutomationPlace;
  /** Whether the caller may turn it off. */
  canTurnOff: boolean;
}

/** The repository's automations of one project, and how its reading stands. */
export interface RepoAutomations {
  repository?: string;
  /** When the default branch was last read. */
  checkedAt?: string;
  /** Why it could not be read last time. */
  error?: string;
  automations: RepoAutomation[];
}

export const repoAutomationsQuery = z.object({ projectId: z.string().min(1) });
export const turnOnRepoAutomationBody = z.object({
  id: z.string().min(1),
  checkVersion: z.string().min(1).max(100),
});
export const saveToRepositoryBody = z.object({
  id: z.string().min(1),
  definitionId: repoAutomationId,
});

export const createAutomationBody = z.object({
  projectId: z.string().min(1, required),
  name: z.string().min(1, required),
  prompt: z.string().min(1, required),
  schedule: z.string().min(1, required),
  provider: z.string().min(1).optional(),
  model: z.string().optional(),
  effort: z.string().min(1).nullable().optional(),
  permissionMode: z.string().optional(),
  check: automationCheck.optional(),
  issues: automationIssues.optional(),
  runsIn: automationPlace.optional(),
});

// Security C1: strict allow-list. Ownership (`userId`), identity (`id`) and
// server-managed bookkeeping (`lastRunAt`, `nextRunAt`, `source`, timestamps)
// are never writable from the request body — unknown keys are rejected.
export const updateAutomationBody = z
  .object({
    projectId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    schedule: z.string().min(1).optional(),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    // null clears it: runs use the model's default effort.
    effort: z.string().min(1).nullable().optional(),
    mode: z.string().min(1).optional(),
    permissionMode: z.string().min(1).optional(),
    enabled: z.boolean().optional(),
    maxRunHistory: z.number().int().positive().optional(),
    baseBranch: z.string().nullable().optional(),
    // null removes it: runs start their agent directly.
    check: automationCheck.nullable().optional(),
    // null: its findings open no issue.
    issues: automationIssues.nullable().optional(),
    runsIn: automationPlace.optional(),
  })
  .strict();

export const runTriageStatus = z.enum(['pending', 'reviewed', 'dismissed'], {
  error: 'triageStatus must be one of: pending, reviewed, dismissed',
});

export const triageRunBody = z.object({ triageStatus: runTriageStatus });

export const listAutomationsQuery = z.object({ projectId: z.string().optional() });

export const automationInboxQuery = z.object({
  projectId: z.string().optional(),
  triageStatus: z.string().optional(),
});

/** Try a check without storing its findings or starting an agent. */
export const tryCheckBody = z.object({ projectId: z.string().min(1), check: automationCheck });
export const checkTrialQuery = z.object({
  projectId: z.string().min(1),
  jobId: z.string().min(1).max(100),
});

export type TryCheckRequest = z.input<typeof tryCheckBody>;
export type CheckTrialRef = z.output<typeof checkTrialQuery>;

/** Where a tried check stands. `findings` are the first ones, `count` is all of them. */
export type CheckTrial =
  | { state: 'running' }
  | { state: 'failed'; reason: string }
  | { state: 'done'; count: number; findings: string[] };

export type CreateAutomationRequest = z.input<typeof createAutomationBody>;
export type UpdateAutomationRequest = z.input<typeof updateAutomationBody>;

/**
 * Why a run failed, which decides what its owner is offered to solve it. A run
 * from before this was stored has none.
 */
export const AUTOMATION_RUN_FAILURES = [
  /** The runner did not answer, so nothing started. */
  'runner',
  /** The place the run works in (its thread, worktree or sandbox) could not be prepared. */
  'workspace',
  /** Its stored check, skill or issue settings cannot be read. */
  'settings',
  /** The check command did not work. */
  'check',
  /** The agent did not start, stopped or ended with an error. */
  'agent',
  /** The runner stopped while the agent worked: the run goes on when its thread does. */
  'interrupted',
  /** The agent's answer is not valid. */
  'answer',
  /** The agent answered, and its issues could not be opened. */
  'issues',
  /** Nobody said how it ended. */
  'lost',
] as const;

export type AutomationRunFailure = (typeof AUTOMATION_RUN_FAILURES)[number];
