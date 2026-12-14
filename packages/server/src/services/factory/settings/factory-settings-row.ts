/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: mapper
 * @domain layer: infrastructure
 *
 * Reading a stored `factory_settings` row: each configured field with its
 * fallback where a column is null or no longer parses.
 */

import {
  DEFAULT_FACTORY_BATCH,
  DEFAULT_MAX_LOW_RISK_LINES,
  DEFAULT_OVERLAP_IGNORED_PATHS,
  factoryStepOverridesSchema,
  MERGE_STAGE,
  type FactoryAutoMerge,
  type FactoryBatchSettings,
  type FactoryDependencies,
  type FactoryMode,
  type FactoryStepOverrides,
  type FactoryTooBig,
} from '@funny/shared/contracts/factory';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { factorySettings } from '../../../db/schema.js';

type Row = typeof factorySettings.$inferSelect;

/** How the factory treats an in-flight blocker: `stack` unless it was set to wait. */
export const dependenciesOf = (row: Row): FactoryDependencies =>
  row.dependencies === 'wait' ? 'wait' : 'stack';

/** What the factory does with a too-large issue: `ask` unless it splits. */
export const tooBigOf = (row: Row): FactoryTooBig => (row.tooBig === 'split' ? 'split' : 'ask');

/** The stored batch settings, or the defaults where a column is null. */
export function batchOf(row: Row): FactoryBatchSettings {
  return {
    size: row.batchSize ?? DEFAULT_FACTORY_BATCH.size,
    waitSeconds:
      row.batchWaitMs === null
        ? DEFAULT_FACTORY_BATCH.waitSeconds
        : Math.round(row.batchWaitMs / 1000),
  };
}

/** A stored mode; anything else reads as manual, which admits only what is sent. */
export const modeOf = (row: Row): FactoryMode =>
  row.mode === 'automatic' ? 'automatic' : 'manual';

/** A stored policy; anything else reads as the careful one. */
export const autoMergeOf = (row: Row): FactoryAutoMerge =>
  row.autoMerge === 'all' ? 'all' : 'low_risk';

const SENSITIVE_PATHS_SCHEMA = z.array(z.string());
const STAGE_LIMITS_SCHEMA = z.record(z.string(), z.number().int().positive());

/** A stored JSON list of globs; a value that no longer parses reads as none. */
export function globsOf(stored: string | null, column: string): string[] {
  if (!stored) return [];
  const parsed = parseStoredJson(SENSITIVE_PATHS_SCHEMA, stored, column);
  return parsed.ok ? parsed.value : [];
}

export const sensitivePathsOf = (row: Row): string[] =>
  globsOf(row.sensitivePaths, 'factory_settings.sensitive_paths');

export const sizeIgnoredPathsOf = (row: Row): string[] =>
  globsOf(row.sizeIgnoredPaths, 'factory_settings.size_ignored_paths');

/** The stored globs, or the default list where the column is null (never saved). */
export const overlapIgnoredPathsOf = (row: Row): string[] =>
  row.overlapIgnoredPaths === null
    ? [...DEFAULT_OVERLAP_IGNORED_PATHS]
    : globsOf(row.overlapIgnoredPaths, 'factory_settings.overlap_ignored_paths');

/** The stored size limit, or the default where the column is null. */
export const maxLowRiskLinesOf = (row: Row): number =>
  row.maxLowRiskLines ?? DEFAULT_MAX_LOW_RISK_LINES;

/** The stored limits, never one for `merge` (it is not tunable). */
export function stageLimitsOf(row: Row): Record<string, number> {
  if (!row.stageLimits) return {};
  const parsed = parseStoredJson(
    STAGE_LIMITS_SCHEMA,
    row.stageLimits,
    'factory_settings.stage_limits',
  );
  if (!parsed.ok) return {};
  const { [MERGE_STAGE]: _merge, ...limits } = parsed.value;
  return limits;
}

/** The stored step overrides; a value that no longer parses reads as none. */
export function stepOverridesOf(row: Row): FactoryStepOverrides {
  if (!row.stepOverrides) return {};
  const parsed = parseStoredJson(
    factoryStepOverridesSchema,
    row.stepOverrides,
    'factory_settings.step_overrides',
  );
  return parsed.ok ? parsed.value : {};
}
