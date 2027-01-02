/**
 * What a user lets their agents choose when they start a thread with
 * `funny_spawn_thread` (`UserProfile.agentThreadModels`, Preferences › Models):
 * a list of provider, model and thinking level, each with a note. An agent names
 * an entry by its key (`agentThreadModelKey`). A call that names none gets the
 * project's default model, which this list does not limit.
 */
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { getEffortLevels } from '../effort-levels.js';
import {
  getProviderModelsWithLabels,
  MODEL_REGISTRY,
  PROVIDER_LABELS,
  providerModelProblem,
} from '../models.js';
import type { EffortLevel } from '../primitives.js';

/** Longest note of an entry, in characters. */
export const AGENT_THREAD_MODEL_NOTE_MAX = 200;

/** Most entries in a list. */
export const AGENT_THREAD_MODELS_MAX = 30;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly EffortLevel[];

const agentThreadModelSchema = z.object({
  provider: z.string().min(1).max(50),
  /** The provider's key of the model (`opus-5.6`), or an id of its own catalog. */
  model: z.string().min(1).max(200),
  /** The thinking level; absent: the model's default. */
  effort: z.enum(EFFORTS).optional(),
  /** When to use it, in the user's words: the agent reads it. Empty for none. */
  note: z.string().trim().max(AGENT_THREAD_MODEL_NOTE_MAX),
});

export type AgentThreadModel = z.output<typeof agentThreadModelSchema>;
type Choice = Pick<AgentThreadModel, 'provider' | 'model' | 'effort'>;

/**
 * How an agent names an entry (`claude:opus-5.6:high`). Look it up in the
 * owner's list, never split it: a model id may hold a `:` of its own.
 */
export function agentThreadModelKey({ provider, model, effort }: Choice): string {
  return [provider, model, effort].filter(Boolean).join(':');
}

/** Why funny cannot run this entry, or null. */
function entryProblem({ provider, model, effort }: Choice): string | null {
  if (!Object.hasOwn(MODEL_REGISTRY, provider)) return `Unknown provider "${provider}"`;
  const problem = providerModelProblem(provider, model);
  if (problem) return problem;
  if (effort && !getEffortLevels(model, provider).some(({ value }) => value === effort)) {
    return `"${model}" has no "${effort}" thinking level`;
  }
  return null;
}

/** What is stored. An entry funny can no longer run is left out by `offeredThreadModels`. */
export const storedAgentThreadModelsSchema = z
  .array(agentThreadModelSchema)
  .max(AGENT_THREAD_MODELS_MAX);

/** What an update sends: entries funny can run, each once. */
export const agentThreadModelsSchema = storedAgentThreadModelsSchema.superRefine((models, ctx) => {
  const seen = new Set<string>();
  for (const [index, entry] of models.entries()) {
    const key = agentThreadModelKey(entry);
    const problem = entryProblem(entry) ?? (seen.has(key) ? `"${key}" is listed twice` : null);
    seen.add(key);
    if (problem) ctx.addIssue({ code: 'custom', path: [index], message: problem });
  }
});

/** The list of a user who changed nothing: the newest Claude model of each family. */
const DEFAULT_AGENT_THREAD_MODELS: readonly AgentThreadModel[] = [
  { provider: 'claude', model: 'opus-5.6', note: '' },
  { provider: 'claude', model: 'sonnet-5.6', note: '' },
  { provider: 'claude', model: 'haiku-5.5', note: '' },
];

export interface OfferedThreadModel extends AgentThreadModel {
  key: string;
  /** In words: provider, model and thinking level. */
  label: string;
}

function choiceLabel({ provider, model, effort }: Choice): string {
  const known = getProviderModelsWithLabels(provider).find(({ value }) => value === model);
  const name = `${PROVIDER_LABELS[provider] ?? provider} ${known?.label ?? model}`;
  return effort ? `${name}, ${effort} thinking` : name;
}

/** What an agent may name. Absent (never chosen): the default list. */
export function offeredThreadModels(
  models: readonly AgentThreadModel[] | null | undefined,
): OfferedThreadModel[] {
  return (models ?? DEFAULT_AGENT_THREAD_MODELS)
    .filter((entry) => entryProblem(entry) === null)
    .map(({ provider, model, effort, note }) => {
      const choice = { provider, model, ...(effort && { effort }) };
      return { ...choice, note, key: agentThreadModelKey(choice), label: choiceLabel(choice) };
    });
}

/** The entry an agent named, null when it named none, or why it may not use it. */
export function chosenThreadModel(
  key: string,
  models: readonly AgentThreadModel[] | null | undefined,
): Result<OfferedThreadModel | null, string> {
  if (!key) return ok(null);
  const offered = offeredThreadModels(models);
  const entry = offered.find((candidate) => candidate.key === key);
  if (entry) return ok(entry);
  return err(
    offered.length > 0
      ? `Your owner does not let agents start threads on "${key}". Use one of: ${offered.map((candidate) => candidate.key).join(', ')}; or name none for the project's default.`
      : "Your owner lets agents choose no model: name none, and the thread gets the project's default.",
  );
}
