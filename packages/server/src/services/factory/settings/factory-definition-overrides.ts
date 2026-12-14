/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Helpers for applying `.funny/factory.yaml` defaults and tracking
 * `factory_settings.overridden_fields` (openspec
 * factory-definition-and-measurement, D2).
 */

import {
  FACTORY_DEFINABLE_FIELDS,
  type FactoryDefinableField,
  type FactoryDefinition,
} from '@funny/shared/contracts/factory-definition';
import { eq } from 'drizzle-orm';
import { errAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factorySettings } from '../../../db/schema.js';
import {
  FACTORY_SETTING_DEFAULTS,
  parseOverriddenFields,
  resolveFactorySettings,
} from '../definition/index.js';
import type { LoadedFactoryDefinition } from '../flow/index.js';
import type {
  FactorySettingsError,
  FactorySettingsView,
  SaveFactorySettingsInput,
  WatchedFactory,
} from './factory-settings.js';

type Row = typeof factorySettings.$inferSelect;

const DEFAULT_COLUMNS_OF: Record<FactoryDefinableField, Partial<Row>> = {
  label: { label: FACTORY_SETTING_DEFAULTS.label },
  flowName: { flowName: FACTORY_SETTING_DEFAULTS.flowName },
  maxConcurrent: { maxConcurrent: FACTORY_SETTING_DEFAULTS.maxConcurrent },
  autoMerge: { autoMerge: FACTORY_SETTING_DEFAULTS.autoMerge },
  sensitivePaths: { sensitivePaths: null },
  sizeGateEnabled: { sizeGateEnabled: 0 },
  maxLowRiskLines: { maxLowRiskLines: null },
  approvalAdjustMaxLines: { approvalAdjustMaxLines: null },
  sizeIgnoredPaths: { sizeIgnoredPaths: null },
  overlapIgnoredPaths: { overlapIgnoredPaths: null },
  stageLimits: { stageLimits: null },
  stepOverrides: { stepOverrides: null },
  stageAgents: { stageAgents: null },
  batch: { batchSize: null, batchWaitMs: null },
  dependencies: { dependencies: null },
  tooBig: { tooBig: null },
  commitSpecPath: { commitSpecPath: null },
  holdPathsAwaitingApproval: { holdPathsAwaitingApproval: 0 },
  baseBranch: { baseBranch: null },
  laneLabelPrefix: { laneLabelPrefix: null },
  laneBranchPrefix: { laneBranchPrefix: null },
  laneFinishBranch: { laneFinishBranch: null },
};

export function mergeOverriddenFields(
  existingRaw: string | null | undefined,
  input: SaveFactorySettingsInput,
): string {
  const next = parseOverriddenFields(existingRaw);
  for (const field of FACTORY_DEFINABLE_FIELDS) {
    if (input[field] !== undefined) next.add(field);
  }
  return JSON.stringify([...next]);
}

/** Apply `.funny/factory.yaml` defaults under a member's explicit overrides. */
export function applyFactoryDefinition(
  factory: WatchedFactory,
  definition: FactoryDefinition | null,
  commit: string | null = null,
): WatchedFactory {
  const overridden = factory.overriddenFields ?? new Set<FactoryDefinableField>();
  const resolved = resolveFactorySettings(factory, overridden, definition);
  return {
    ...factory,
    ...resolved.settings,
    definitionCommit: definition ? commit : null,
  };
}

/** Apply `.funny/factory.yaml` resolution and status metadata to a settings view. */
export function applyDefinitionToView(
  view: FactorySettingsView,
  overriddenFields: ReadonlySet<FactoryDefinableField>,
  loaded: LoadedFactoryDefinition | null,
): FactorySettingsView {
  const definition = loaded?.status === 'valid' ? loaded.definition : null;
  const resolved = resolveFactorySettings(view, overriddenFields, definition);
  return {
    ...view,
    ...resolved.settings,
    settingSources: resolved.sources,
    definition: {
      commit: loaded?.commit ?? null,
      present: loaded !== null && loaded.status !== 'absent',
      errors: loaded?.status === 'invalid' ? loaded.errors : [],
    },
  };
}

/** Clear one member override from `factory_settings` and reset its column(s) to default. */
export function clearMemberOverride(
  row: Row | null,
  field: FactoryDefinableField,
  storage: (cause: unknown) => FactorySettingsError,
): ResultAsync<Row, FactorySettingsError> {
  if (!row) {
    return errAsync<Row, FactorySettingsError>({
      kind: 'not-found',
      message: 'Factory not found',
    });
  }
  const next = parseOverriddenFields(row.overriddenFields);
  next.delete(field);
  const now = new Date().toISOString();
  const patch: Partial<Row> = {
    ...DEFAULT_COLUMNS_OF[field],
    overriddenFields: JSON.stringify([...next]),
    blockedReason: null,
    updatedAt: now,
  };
  return ResultAsync.fromPromise(
    db.update(factorySettings).set(patch).where(eq(factorySettings.id, row.id)),
    storage,
  ).map(() => ({ ...row, ...patch }));
}
