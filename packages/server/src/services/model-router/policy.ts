/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which Claude model a turn of a thread set to `auto` runs on, from what the
 * engine said about it (openspec `auto-model-routing`). Pure.
 *
 * Switchyard tells two tiers apart, hard and not hard. The third one here, the
 * light model, needs evidence of its own: an easy score alone also covers
 * ordinary work described in few words ("fix the login").
 */
import type { AgentModel } from '@funny/shared';
import { DEFAULT_MODEL, isModelForProvider } from '@funny/shared/models';

import type { EngineVerdict } from './protocol.js';

export type Tier = 'light' | 'mid' | 'frontier';

const ORDER: readonly Tier[] = ['light', 'mid', 'frontier'];

const TIER_MODEL: Record<Tier, AgentModel> = {
  light: 'haiku-5.5',
  mid: 'sonnet-5.6',
  frontier: DEFAULT_MODEL,
};

/** A light task scored at most this in the sample of `worker.ts`. */
const LIGHT_DIFFICULTY = 0.05;
/** A longer message describes more than one small change. */
const LIGHT_LENGTH = 160;

/** Small changes that need no judgement, in English and Spanish, without accents. */
const SMALL_CHANGE = [
  /\b(typos?|misspell\w*|errata|falta de ortografia)\b/,
  /\b(rename|renombra\w*)\b/,
  /\b(change|update|cambia\w*|actualiza\w*|pon)\b.*\b(colou?r|text|label|title|icon|texto|etiqueta|titulo|icono|boton)\b/,
  /\b(bump|sube|subir)\b.*\bversion\b/,
  /\b(format|formatea\w*|lint)\b/,
  /^\s*(please |por favor,? )?(commit|push|haz (un )?(commit|push))\b/,
  /\b(run|corre|ejecuta)\b.*\b(tests?|pruebas|lint|build)\b/,
  /\b(add|anade|agrega)\b.*\b(comment|comentario)\b/,
];

/** The words of a reply that only tells the agent to go on. */
const CONTINUATION = new Set(
  (
    'si yes yep ok okay dale vale claro perfecto perfect great genial gracias thanks thank you ' +
    'hazlo do it go ahead on adelante continua continue sigue proceed procede no please por favor'
  ).split(' '),
);

/** Lower case and without accents, which `\b` does not count as letters. */
const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** The tier of a model a turn ran on; undefined for one of another provider. */
export function tierOfModel(model: string): Tier | undefined {
  // SAFETY: isModelForProvider only looks the string up in the model registry.
  if (!isModelForProvider('claude', model as AgentModel)) return undefined;
  if (model.startsWith('haiku')) return 'light';
  return model.startsWith('sonnet') ? 'mid' : 'frontier';
}

/** Whether `prompt` only goes on with the work: it says nothing to judge. */
export function isContinuation(prompt: string): boolean {
  const text = prompt.trim();
  if (text === '' || /^\/\S+$/.test(text)) return true;
  const words = plain(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 0 && words.every((word) => CONTINUATION.has(word));
}

function judgedTier(prompt: string, verdict: EngineVerdict): Tier {
  if (verdict.tier === 'capable') return 'frontier';
  const text = plain(prompt);
  const small =
    verdict.difficulty <= LIGHT_DIFFICULTY &&
    prompt.length <= LIGHT_LENGTH &&
    SMALL_CHANGE.some((pattern) => pattern.test(text));
  return small ? 'light' : 'mid';
}

/**
 * The tier of a turn. Never below the thread's previous one: another model
 * starts without the provider's prompt cache, so reading the whole
 * conversation again costs more than the cheaper turn saves.
 */
export function chooseTier(
  prompt: string,
  previous: Tier | undefined,
  verdict: EngineVerdict,
): Tier {
  const judged = judgedTier(prompt, verdict);
  return previous && ORDER.indexOf(previous) > ORDER.indexOf(judged) ? previous : judged;
}

export function modelOfTier(tier: Tier): AgentModel {
  return TIER_MODEL[tier];
}
