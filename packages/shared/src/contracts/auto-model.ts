/**
 * The levels of the automatic model (openspec `auto-model-routing`): the router
 * says how hard a turn is, and the user says which model each level runs on, of
 * any provider. Browser-safe.
 */
import { z } from 'zod';

import { DEFAULT_MODEL, MODEL_REGISTRY, providerModelProblem } from '../models.js';

/** From the cheapest to the strongest. A thread moves up this list, never down. */
export const AUTO_MODEL_LEVELS = ['light', 'mid', 'frontier'] as const;

export type AutoModelLevel = (typeof AUTO_MODEL_LEVELS)[number];

/** A provider and one of its models. */
export const modelChoiceSchema = z
  .object({ provider: z.string().min(1).max(64), model: z.string().min(1).max(200) })
  .superRefine(({ provider, model }, ctx) => {
    const problem =
      (Object.hasOwn(MODEL_REGISTRY, provider) ? null : `Unknown provider "${provider}"`) ??
      providerModelProblem(provider, model);
    if (problem) ctx.addIssue({ code: 'custom', path: ['model'], message: problem });
  });

export type ModelChoice = z.infer<typeof modelChoiceSchema>;

export type AutoModelLevels = Record<AutoModelLevel, ModelChoice>;

/** The levels a user changed; null gives one its default back. */
export const autoModelLevelChangesSchema = z
  .object({
    light: modelChoiceSchema.nullable(),
    mid: modelChoiceSchema.nullable(),
    frontier: modelChoiceSchema.nullable(),
  })
  .partial();

export type AutoModelLevelChanges = z.infer<typeof autoModelLevelChangesSchema>;

const storedLevel = modelChoiceSchema.nullable().catch(null);

/** The stored changes: a model funny no longer has costs its own level only. */
export const storedAutoModelLevelsSchema = z
  .object({ light: storedLevel, mid: storedLevel, frontier: storedLevel })
  .partial();

export const DEFAULT_AUTO_MODEL_LEVELS: Readonly<AutoModelLevels> = {
  light: { provider: 'claude', model: 'haiku-5.5' },
  mid: { provider: 'claude', model: 'sonnet-5.6' },
  frontier: { provider: 'claude', model: DEFAULT_MODEL },
};

/** Every level, with the default of the ones the user did not change. */
export function resolveAutoModelLevels(changes: AutoModelLevelChanges): AutoModelLevels {
  return {
    light: changes.light ?? DEFAULT_AUTO_MODEL_LEVELS.light,
    mid: changes.mid ?? DEFAULT_AUTO_MODEL_LEVELS.mid,
    frontier: changes.frontier ?? DEFAULT_AUTO_MODEL_LEVELS.frontier,
  };
}
