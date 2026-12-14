/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Pure resolution of effective factory settings from three layers (openspec
 * factory-definition-and-measurement, D2):
 *   1. member's explicit override (`overriddenFields`)
 *   2. repository `.funny/factory.yaml` default
 *   3. built-in default
 */

import {
  DEFAULT_FACTORY_BATCH,
  DEFAULT_LANE_BRANCH_PREFIX,
  DEFAULT_LANE_LABEL_PREFIX,
  DEFAULT_MAX_LOW_RISK_LINES,
  DEFAULT_OVERLAP_IGNORED_PATHS,
  type FactorySettings,
} from '@funny/shared/contracts/factory';
import {
  FACTORY_DEFINABLE_FIELDS,
  factoryDefinableFieldSchema,
  type FactoryDefinableField,
  type FactoryDefinition,
  type FactorySettingSources,
} from '@funny/shared/contracts/factory-definition';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

export type DefinableFactorySettings = Pick<FactorySettings, FactoryDefinableField>;

export const FACTORY_SETTING_DEFAULTS: DefinableFactorySettings = {
  label: 'ready-for-agent',
  flowName: 'issue-to-merge',
  maxConcurrent: 2,
  autoMerge: 'low_risk',
  sensitivePaths: [],
  sizeGateEnabled: false,
  maxLowRiskLines: DEFAULT_MAX_LOW_RISK_LINES,
  sizeIgnoredPaths: [],
  overlapIgnoredPaths: [...DEFAULT_OVERLAP_IGNORED_PATHS],
  approvalAdjustMaxLines: 0,
  stageLimits: {},
  stepOverrides: {},
  stageAgents: {},
  batch: DEFAULT_FACTORY_BATCH,
  dependencies: 'stack',
  tooBig: 'ask',
  commitSpecPath: '',
  holdPathsAwaitingApproval: false,
  baseBranch: '',
  laneLabelPrefix: DEFAULT_LANE_LABEL_PREFIX,
  laneBranchPrefix: DEFAULT_LANE_BRANCH_PREFIX,
  laneFinishBranch: '',
};

const STORED_STRINGS_SCHEMA = z.array(z.string());

/** Parse the JSON array stored in `factory_settings.overridden_fields`. */
export function parseOverriddenFields(raw: string | null | undefined): Set<FactoryDefinableField> {
  if (!raw) return new Set();
  const parsed = parseStoredJson(STORED_STRINGS_SCHEMA, raw, 'factory_settings.overridden_fields');
  if (!parsed.ok) return new Set();
  const out = new Set<FactoryDefinableField>();
  for (const item of parsed.value) {
    const check = factoryDefinableFieldSchema.safeParse(item);
    if (check.success) out.add(check.data);
  }
  return out;
}

/** Map a validated `.funny/factory.yaml` definition to partial `DefinableFactorySettings`. */
function definitionToPartialSettings(
  definition: FactoryDefinition | null | undefined,
): Partial<DefinableFactorySettings> {
  if (!definition) return {};
  const batch = definition.batch
    ? {
        size: definition.batch.size ?? DEFAULT_FACTORY_BATCH.size,
        waitSeconds: definition.batch.wait_seconds ?? DEFAULT_FACTORY_BATCH.waitSeconds,
      }
    : undefined;
  return {
    label: definition.label,
    flowName: definition.flow,
    maxConcurrent: definition.max_concurrent,
    autoMerge: definition.auto_merge,
    sensitivePaths: definition.sensitive_paths,
    sizeGateEnabled: definition.size_gate_enabled,
    maxLowRiskLines: definition.max_low_risk_lines,
    sizeIgnoredPaths: definition.size_ignored_paths,
    overlapIgnoredPaths: definition.overlap_ignored_paths,
    approvalAdjustMaxLines: definition.approval_adjust_max_lines,
    stageLimits: definition.stage_limits,
    stepOverrides: definition.step_overrides,
    stageAgents: definition.stage_agents,
    batch,
    dependencies: definition.dependencies,
    tooBig: definition.too_big,
    commitSpecPath: definition.commit_spec_path,
    holdPathsAwaitingApproval: definition.hold_paths_awaiting_approval,
    baseBranch: definition.base_branch,
    laneLabelPrefix: definition.lane_label_prefix,
    laneBranchPrefix: definition.lane_branch_prefix,
    laneFinishBranch: definition.lane_finish_branch,
  };
}

export interface ResolvedFactorySettings {
  settings: DefinableFactorySettings;
  sources: FactorySettingSources;
}

/**
 * Resolve every definable setting according to precedence:
 *   member (in `overriddenFields`) > repository (`definition`) > built-in default.
 */
export function resolveFactorySettings(
  member: DefinableFactorySettings,
  overriddenFields: ReadonlySet<FactoryDefinableField>,
  definition: FactoryDefinition | null | undefined,
): ResolvedFactorySettings {
  const repo = definitionToPartialSettings(definition);
  const settings = { ...FACTORY_SETTING_DEFAULTS };
  // SAFETY: every key in FACTORY_DEFINABLE_FIELDS is populated in the loop immediately below.
  const sources = {} as FactorySettingSources;

  for (const field of FACTORY_DEFINABLE_FIELDS) {
    if (overriddenFields.has(field)) {
      assignField(settings, field, member[field]);
      sources[field] = 'member';
    } else if (repo[field] !== undefined) {
      assignField(settings, field, repo[field]);
      sources[field] = 'repository';
    } else {
      assignField(settings, field, FACTORY_SETTING_DEFAULTS[field]);
      sources[field] = 'default';
    }
  }

  return { settings, sources };
}

function assignField<K extends FactoryDefinableField>(
  target: DefinableFactorySettings,
  key: K,
  value: DefinableFactorySettings[K],
): void {
  target[key] = value;
}
