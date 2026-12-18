/**
 * What the agent implementing a factory run noticed outside its ticket
 * (openspec project-orchestrator-tools, D8): a bug elsewhere, a flaky test,
 * debt, a follow-up the ticket did not ask for. A finding is open, became an
 * issue once, or was dismissed. No gate reads it. Browser-safe.
 */
import { z } from 'zod';

export const FACTORY_FINDING_KINDS = ['bug', 'flaky-test', 'debt', 'follow-up'] as const;
export type FactoryFindingKind = (typeof FACTORY_FINDING_KINDS)[number];

export const FACTORY_FINDING_STATES = ['open', 'issue_opened', 'dismissed'] as const;
export type FactoryFindingState = (typeof FACTORY_FINDING_STATES)[number];

/** Findings one run may hold. */
export const MAX_FINDINGS_PER_RUN = 10;
export const MAX_FINDING_TITLE = 120;
export const MAX_FINDING_DETAIL = 2_000;
export const MAX_FINDING_PATHS = 10;
export const MAX_DISMISS_REASON = 300;

/** What an implementing agent reports. */
export const reportFindingSchema = z.object({
  kind: z.enum(FACTORY_FINDING_KINDS),
  title: z.string().trim().min(1).max(MAX_FINDING_TITLE),
  detail: z.string().trim().max(MAX_FINDING_DETAIL).default(''),
  paths: z.array(z.string().trim().min(1).max(512)).max(MAX_FINDING_PATHS).default([]),
});
export type ReportFindingInput = z.input<typeof reportFindingSchema>;

export const factoryFindingsInput = z
  .object({ projectId: z.string().min(1), runId: z.string().min(1) })
  .strict();

export const dismissFindingSchema = z.object({
  projectId: z.string().min(1),
  findingId: z.string().min(1),
  reason: z.string().trim().min(1).max(MAX_DISMISS_REASON),
});
export type DismissFindingInput = z.infer<typeof dismissFindingSchema>;

/** A finding as the board and an agent read it. */
export interface FactoryRunFinding {
  id: string;
  runId: string;
  kind: FactoryFindingKind;
  title: string;
  detail: string;
  paths: string[];
  state: FactoryFindingState;
  /** The issue it became; null while open, dismissed, or while its issue is being opened. */
  issueNumber: number | null;
  dismissReason: string | null;
  createdAt: string;
}
