/**
 * The judge of the automatic model (openspec `auto-model-routing`): a small
 * model the runner asks how hard a message is, with the user's own account.
 * What both ends and the picker need to know of it. Browser-safe.
 */
import { z } from 'zod';

import { AUTO_MODEL_LEVELS } from './auto-model.js';
import type { UtilityModelSetting } from './profile.js';

/** What the judge said of a message, and who it was: the record of the turn keeps it. */
export const judgeVerdictSchema = z.object({
  level: z.enum(AUTO_MODEL_LEVELS),
  /** `provider:model`. */
  model: z.string().min(1).max(200),
  /** The version of its instructions. */
  version: z.string().min(1).max(64),
  durationMs: z.number().int().nonnegative().default(0),
});

export type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

/** The one it was measured with, not the `haiku` of the other helper texts. */
const DEFAULT_JUDGE: UtilityModelSetting = { provider: 'claude', model: 'haiku-5.5' };

/** Answer in about a second; the other ones start a whole agent for each question. */
const FAST_PROVIDERS: ReadonlySet<string> = new Set([
  'claude',
  'claude-sdk',
  'anthropic',
  'openai',
  'ollama',
  'openai-compatible',
]);

/**
 * The model that judges for a user: the utility model they chose for helper
 * texts, else Claude Haiku 5.5. Null when theirs is too slow to ask at each turn:
 * the message never goes to a provider they did not choose.
 */
export function judgeModelOf(utility: UtilityModelSetting | null): UtilityModelSetting | null {
  const setting = utility ?? DEFAULT_JUDGE;
  return FAST_PROVIDERS.has(setting.provider) ? setting : null;
}

/** The words of a reply that only tells the agent to go on. */
const CONTINUATION = new Set(
  (
    'si yes yep ok okay dale vale claro perfecto perfect great genial gracias thanks thank you ' +
    'hazlo do it go ahead on adelante continua continue sigue proceed procede no please por favor'
  ).split(' '),
);

/** Whether `prompt` only goes on with the work: it says nothing to judge. */
export function isContinuation(prompt: string): boolean {
  const text = prompt.trim();
  if (text === '' || /^\/\S+$/.test(text)) return true;
  const words =
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 0 && words.every((word) => CONTINUATION.has(word));
}
