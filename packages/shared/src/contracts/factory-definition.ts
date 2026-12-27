/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: contract
 * @domain layer: shared
 *
 * Schema and metadata for `.funny/factory.yaml` on the default branch
 * (openspec factory-definition-and-measurement, D2). Strict: unknown keys fail
 * except extension keys starting with `x-`, which are ignored. Member-only
 * switches (`enabled`, `mode`, pull request comments) are explicitly refused.
 */

import { z } from 'zod';

import { parseStoredJson } from '../json-validation.js';
import { factoryCommitSpecPathSchema } from './factory-spec.js';
import { factoryStageAgentsSchema } from './factory-stage-agents.js';
import {
  APPROVAL_ADJUST_LINES_RANGE,
  factoryBaseBranchSchema,
  factoryFlowNameSchema,
  factoryLabelSchema,
  factoryLaneBranchPrefixSchema,
  factoryLaneLabelPrefixSchema,
  factoryStageLimitsSchema,
  factoryStepOverridesSchema,
  LOW_RISK_LINES_RANGE,
  MAX_SENSITIVE_PATHS,
  MAX_SIZE_IGNORED_PATHS,
} from './factory.js';

export const FACTORY_DEFINITION_PATH = '.funny/factory.yaml';

/** Read-only stages whose environment is fixed (no project secrets, no network). */
export const READ_ONLY_STAGE_NAMES = new Set([
  'triage',
  'review',
  'sentinel',
  'scorer',
  'comment_triage',
  'lane_sync',
  'lane_finish',
  'lane_analysis',
  'flow_setup',
]);

/** Keys that may never be declared in `.funny/factory.yaml` (member-only switches). */
export const FACTORY_MEMBER_ONLY_KEYS = new Set([
  'enabled',
  'mode',
  'pr_comments',
  'prComments',
  'pr_comments_since',
  'prCommentsSince',
  'pr_comment_bots',
  'prCommentBots',
  // It is about the member's own provider login, not the repository.
  'usage_hold_percent',
  'usageHoldPercent',
]);

/** Every `FactorySettings` field that `.funny/factory.yaml` may supply a default for. */
export const FACTORY_DEFINABLE_FIELDS = [
  'label',
  'flowName',
  'maxConcurrent',
  'autoMerge',
  'sensitivePaths',
  'sizeGateEnabled',
  'maxLowRiskLines',
  'sizeIgnoredPaths',
  'overlapIgnoredPaths',
  'approvalAdjustMaxLines',
  'stageLimits',
  'stepOverrides',
  'stageAgents',
  'batch',
  'dependencies',
  'tooBig',
  'commitSpecPath',
  'holdPathsAwaitingApproval',
  'baseBranch',
  'laneLabelPrefix',
  'laneBranchPrefix',
  'laneFinishBranch',
] as const;

export type FactoryDefinableField = (typeof FACTORY_DEFINABLE_FIELDS)[number];

export const factoryDefinableFieldSchema = z.enum(FACTORY_DEFINABLE_FIELDS);

export type FactorySettingSource = 'member' | 'repository' | 'default';

export type FactorySettingSources = Record<FactoryDefinableField, FactorySettingSource>;

export interface FactoryDefinitionStatus {
  /** Default-branch commit the definition file was read at, or null when absent/unreadable. */
  commit: string | null;
  /** Whether `.funny/factory.yaml` exists on the default branch. */
  present: boolean;
  /** Validation errors when the file exists and is invalid; empty otherwise. */
  errors: string[];
  /** Secret names listed in `stages.<step>.secrets` that no project secret matches (warnings only). */
  missingSecrets?: Array<{ stage: string; secret: string }>;
}

const stageNetworkPolicySchema = z
  .object({
    allow: z.array(z.string().trim().min(1).max(253)).max(100),
  })
  .strict();

/** What a stage's agent may use: the project secrets it receives, the hosts it reaches. */
export const factoryStageEnvironmentSchema = z
  .object({
    secrets: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    network: stageNetworkPolicySchema.optional(),
  })
  .strict();

export type FactoryStageEnvironment = z.infer<typeof factoryStageEnvironmentSchema>;

/**
 * The environment stored on a thread (`threads.stage_environment`), or null
 * for a thread no stage limits. A value that cannot be read gives nothing: no
 * secret and no network, never the unlimited default.
 */
export function parseStageEnvironment(
  raw: string | null | undefined,
): FactoryStageEnvironment | null {
  if (raw === null || raw === undefined) return null;
  const parsed = parseStoredJson(factoryStageEnvironmentSchema, raw, 'stage environment');
  return parsed.ok ? parsed.value : { secrets: [], network: { allow: [] } };
}

const stagesSchema = z
  .record(z.string().min(1).max(64), factoryStageEnvironmentSchema)
  .superRefine((stages, ctx) => {
    for (const [name, env] of Object.entries(stages)) {
      if (!READ_ONLY_STAGE_NAMES.has(name)) continue;
      if (env.secrets !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [name, 'secrets'],
          message: `Read-only stage "${name}" receives no project secrets and cannot declare stages.${name}.secrets`,
        });
      }
      if (env.network !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [name, 'network'],
          message: `Read-only stage "${name}" has no network access and cannot declare stages.${name}.network`,
        });
      }
    }
  });

const intakeEntrySchema = z
  .object({
    label: factoryLabelSchema,
    flow: factoryFlowNameSchema,
  })
  .strict();

export type FactoryIntakeEntry = z.infer<typeof intakeEntrySchema>;

const intakeListSchema = z
  .array(intakeEntrySchema)
  .min(1)
  .max(20)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < entries.length; i++) {
      const normalized = entries[i].label.trim().toLowerCase();
      if (seen.has(normalized)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'label'],
          message: `Duplicate intake label "${entries[i].label}"`,
        });
      }
      seen.add(normalized);
    }
  });

const batchDefinitionSchema = z
  .object({
    size: z.number().int().min(1).max(10).optional(),
    wait_seconds: z.number().int().min(0).max(600).optional(),
  })
  .strict();

export const factoryDefinitionSchema = z
  .object({
    label: factoryLabelSchema.optional(),
    flow: factoryFlowNameSchema.optional(),
    max_concurrent: z.number().int().min(1).max(20).optional(),
    auto_merge: z.enum(['low_risk', 'all']).optional(),
    sensitive_paths: z.array(z.string().trim().min(1).max(200)).max(MAX_SENSITIVE_PATHS).optional(),
    size_gate_enabled: z.boolean().optional(),
    max_low_risk_lines: z
      .number()
      .int()
      .min(LOW_RISK_LINES_RANGE.min)
      .max(LOW_RISK_LINES_RANGE.max)
      .optional(),
    size_ignored_paths: z
      .array(z.string().trim().min(1).max(200))
      .max(MAX_SIZE_IGNORED_PATHS)
      .optional(),
    overlap_ignored_paths: z
      .array(z.string().trim().min(1).max(200))
      .max(MAX_SIZE_IGNORED_PATHS)
      .optional(),
    approval_adjust_max_lines: z
      .number()
      .int()
      .min(APPROVAL_ADJUST_LINES_RANGE.min)
      .max(APPROVAL_ADJUST_LINES_RANGE.max)
      .optional(),
    stage_limits: factoryStageLimitsSchema.optional(),
    step_overrides: z.lazy(() => factoryStepOverridesSchema).optional(),
    stage_agents: factoryStageAgentsSchema.optional(),
    batch: batchDefinitionSchema.optional(),
    dependencies: z.enum(['wait', 'stack']).optional(),
    too_big: z.enum(['ask', 'split']).optional(),
    commit_spec_path: factoryCommitSpecPathSchema.optional(),
    hold_paths_awaiting_approval: z.boolean().optional(),
    base_branch: factoryBaseBranchSchema.optional(),
    lane_label_prefix: factoryLaneLabelPrefixSchema.optional(),
    lane_branch_prefix: factoryLaneBranchPrefixSchema.optional(),
    lane_finish_branch: factoryBaseBranchSchema.optional(),
    stages: stagesSchema.optional(),
    intake: intakeListSchema.optional(),
  })
  .strict();

export type FactoryDefinition = z.infer<typeof factoryDefinitionSchema>;

export type FactoryDefinitionParseResult =
  | { ok: true; value: FactoryDefinition }
  | { ok: false; errors: string[] };

const rawDefinitionObjectSchema = z.record(z.string(), z.unknown());

/**
 * Validate a parsed YAML value for `.funny/factory.yaml`.
 * Top-level keys starting with `x-` are ignored; member-only keys and unknown
 * keys fail with actionable messages.
 */
export function validateFactoryDefinition(
  raw: z.input<typeof rawDefinitionObjectSchema> | null | undefined,
): FactoryDefinitionParseResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: {} };
  }
  const obj = rawDefinitionObjectSchema.safeParse(raw);
  if (!obj.success) {
    return { ok: false, errors: ['Expected a YAML mapping at the root of .funny/factory.yaml'] };
  }

  const memberOnlyErrors: string[] = [];
  const filteredEntries: Array<[string, z.infer<typeof rawDefinitionObjectSchema>[string]]> = [];
  for (const [key, value] of Object.entries(obj.data)) {
    if (key.startsWith('x-')) continue;
    if (FACTORY_MEMBER_ONLY_KEYS.has(key)) {
      memberOnlyErrors.push(
        `"${key}" is a member-only setting and cannot be declared in ${FACTORY_DEFINITION_PATH}`,
      );
      continue;
    }
    filteredEntries.push([key, value]);
  }

  if (memberOnlyErrors.length > 0) {
    return { ok: false, errors: memberOnlyErrors };
  }

  const parsed = factoryDefinitionSchema.safeParse(Object.fromEntries(filteredEntries));
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }

  return { ok: true, value: parsed.data };
}

export const dropFactoryOverrideInput = z
  .object({
    projectId: z.string().min(1),
    field: factoryDefinableFieldSchema,
  })
  .strict();

export type DropFactoryOverrideInput = z.infer<typeof dropFactoryOverrideInput>;
