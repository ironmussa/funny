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
