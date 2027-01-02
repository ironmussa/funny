/**
 * Browser-safe contracts and constants for Pulse (`/pulse`), the per-user
 * proactive briefing and coordination thread over Threads, Issue Factory,
 * Automations, and Workflows.
 */
import { z } from 'zod';

export const PULSE_ENTITY_TYPES = [
  'thread',
  'factory_run',
  'automation_run',
  'workflow_approval',
] as const;

export type PulseEntityType = (typeof PULSE_ENTITY_TYPES)[number];

export const PULSE_ITEM_STATUSES = [
  'waiting',
  'completed_unread',
  'blocked',
  'failed',
  'resolved',
] as const;

export type PulseItemStatus = (typeof PULSE_ITEM_STATUSES)[number];

export const PULSE_DEFAULT_MODEL = 'sonnet-5.6';
export const PULSE_DEFAULT_PROVIDER = 'claude';
export const PULSE_DEBOUNCE_MS = 30_000;
export const PULSE_SESSION_ROTATE_TURNS = 25;

/**
 * Mutating tools that MUST be denied during an automatic proactive Pulse wake
 * (`source: 'pulse'`). User-initiated turns in `/pulse` may invoke them.
 */
export const PULSE_WAKE_DISALLOWED_TOOLS: readonly string[] = [
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'mcp__funny__funny_send_to_thread',
  'mcp__funny__funny_thread_set_stage',
  'mcp__funny__funny_remove_queued_message',
  'mcp__funny__funny_spawn_thread',
  'mcp__funny__funny_run_command',
  'mcp__funny__funny_stop_command',
  'mcp__funny__funny_run_checks',
  'mcp__funny__funny_move_to_worktree',
  'mcp__funny__funny_factory_control',
  'mcp__funny__funny_factory_send_issues',
  'mcp__funny__funny_factory_request_approval',
  'mcp__funny__funny_factory_dismiss_finding',
  'mcp__funny__funny_factory_report_finding',
  'mcp__funny__funny_automation_create',
  'mcp__funny__funny_automation_update',
  'mcp__funny__funny_automation_delete',
  'mcp__funny__funny_automation_trigger',
  'mcp__funny__funny_issue_create',
  'mcp__funny__funny_issue_comment',
  'mcp__funny__funny_issue_update',
  'mcp__funny__funny_request_secret',
  'mcp__funny__funny_delete_secret',
];

export const pulseEntityTypeSchema = z.enum(PULSE_ENTITY_TYPES);
export const pulseItemStatusSchema = z.enum(PULSE_ITEM_STATUSES);

export const pulseIndexQuerySchema = z
  .object({
    includeResolved: z.boolean().optional(),
    entityType: pulseEntityTypeSchema.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .optional();

export type PulseIndexQuery = z.input<typeof pulseIndexQuerySchema>;

export const pulseMarkSeenSchema = z.object({
  itemIds: z.array(z.string().min(1)).max(200).optional(),
  all: z.boolean().optional(),
});

export type PulseMarkSeenInput = z.input<typeof pulseMarkSeenSchema>;

export const pulseSetPausedSchema = z.object({
  paused: z.boolean(),
});

export type PulseSetPausedInput = z.input<typeof pulseSetPausedSchema>;

export const pulseMetaSchema = z
  .object({
    threadStatus: z.string().optional(),
    waitingReason: z.string().optional(),
    factoryId: z.string().optional(),
    issueNumber: z.number().optional(),
    state: z.string().optional(),
    prUrl: z.string().nullable().optional(),
    automationId: z.string().optional(),
    hasFindings: z.boolean().optional(),
    threadId: z.string().nullable().optional(),
  })
  .strict();

export type PulseItemMeta = z.infer<typeof pulseMetaSchema>;

export const pulseEventPayloadSchema = z.object({
  title: z.string(),
  summary: z.string(),
  deepLink: z.string(),
  projectName: z.string().nullable().optional(),
  prUrl: z.string().nullable().optional(),
});

export type PulseEventPayload = z.infer<typeof pulseEventPayloadSchema>;

export interface PulseIndexItem {
  id: string;
  entityType: PulseEntityType;
  entityId: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  status: PulseItemStatus;
  summary: string;
  deepLink: string;
  meta: PulseItemMeta | null;
  lastEventAt: string;
  seenAt: string | null;
  resolvedAt: string | null;
  updatedAt: string;
}

export interface PulseCounts {
  total: number;
  unread: number;
  threads: number;
  factory: number;
  automations: number;
  workflows: number;
}

export interface PulseStateResponse {
  threadId: string | null;
  paused: boolean;
  counts: PulseCounts;
  items: PulseIndexItem[];
}
