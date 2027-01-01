/**
 * The models a user lets their agents choose when they start a thread with
 * `funny_spawn_thread` (`UserProfile.agentThreadModels`, Preferences › Models).
 * Claude models only: the tool names a model, never a provider. A call that
 * names none gets the project's default model, which this list does not limit.
 */
import { z } from 'zod';

import { getProviderModelsWithLabels } from '../models.js';

/** Longest note of a model, in characters. */
export const AGENT_THREAD_MODEL_NOTE_MAX = 200;

const LABELS: ReadonlyMap<string, string> = new Map(
  getProviderModelsWithLabels('claude').map(({ value, label }) => [value, label]),
);

const agentThreadModelSchema = z.object({
  /** A key of the Claude models (`opus-5.6`). */
  model: z.string().min(1).max(100),
  /** When to use it, in the user's words: the agent reads it. Empty for none. */
  note: z.string().trim().max(AGENT_THREAD_MODEL_NOTE_MAX),
});

export type AgentThreadModel = z.infer<typeof agentThreadModelSchema>;

/** What is stored. A model funny no longer has is left out by `offeredThreadModels`. */
export const storedAgentThreadModelsSchema = z.array(agentThreadModelSchema).max(50);

/** What an update sends: known models, each once. */
export const agentThreadModelsSchema = storedAgentThreadModelsSchema
  .refine((models) => models.every(({ model }) => LABELS.has(model)), 'Unknown Claude model')
  .refine(
    (models) => new Set(models.map(({ model }) => model)).size === models.length,
    'A model is listed twice',
  );

/** The list of a user who changed nothing: the newest model of each family. */
export const DEFAULT_AGENT_THREAD_MODELS: readonly AgentThreadModel[] = [
  { model: 'opus-5.6', note: '' },
  { model: 'sonnet-5.6', note: '' },
  { model: 'haiku-5.5', note: '' },
];

export interface OfferedThreadModel extends AgentThreadModel {
  label: string;
}

/** The models an agent may name, with their labels. Absent (never chosen): the default list. */
export function offeredThreadModels(
  models: readonly AgentThreadModel[] | null | undefined,
): OfferedThreadModel[] {
  return (models ?? DEFAULT_AGENT_THREAD_MODELS).flatMap(({ model, note }) => {
    const label = LABELS.get(model);
    return label ? [{ model, note, label }] : [];
  });
}

/** Why an agent may not start a thread on `model`, or null. Empty names none. */
export function threadModelProblem(
  model: string,
  models: readonly AgentThreadModel[] | null | undefined,
): string | null {
  if (!model) return null;
  const offered = offeredThreadModels(models).map((entry) => entry.model);
  if (offered.includes(model)) return null;
  return offered.length > 0
    ? `Your owner does not let agents start threads on "${model}". Use one of: ${offered.join(', ')}; or name none for the project's default.`
    : "Your owner lets agents choose no model: name none, and the thread gets the project's default.";
}
