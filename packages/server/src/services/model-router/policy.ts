/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which level a turn of a thread set to the automatic model is, from what the
 * engine said about it, and which model that level runs on: the user's choice,
 * of any provider (openspec `auto-model-routing`). Pure.
 *
 * Switchyard tells two tiers apart, hard and not hard. The third one here, the
 * light level, needs evidence of its own: an easy score alone also covers
 * ordinary work described in few words ("fix the login").
 */
import type { AgentModel, AgentProvider } from '@funny/shared';
import {
  AUTO_MODEL_LEVELS,
  type AutoModelLevel,
  type AutoModelLevels,
  type ModelChoice,
} from '@funny/shared/contracts/auto-model';
import {
  DEFAULT_PROVIDER,
  getDefaultModel,
  isModelForProvider,
  MODEL_REGISTRY,
} from '@funny/shared/models';

import type { EngineVerdict } from './protocol.js';

/** What the runner can start this turn with. */
export interface Runnable {
  /** The providers installed there that hold the agent to the thread's limits. */
  providers: readonly string[];
  /** Claude models its Claude Code is too old for. */
  unavailableModels: readonly string[];
  /** The provider of the thread's last turn. */
  current: string;
}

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

/**
 * The level of a model the user chose by hand: the one it is set for, else
 * Claude's own families. Undefined for any other model.
 */
export function levelOfModel(model: string, levels: AutoModelLevels): AutoModelLevel | undefined {
  const set = [...AUTO_MODEL_LEVELS].reverse().find((level) => levels[level].model === model);
  if (set) return set;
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

function judgedLevel(prompt: string, verdict: EngineVerdict): AutoModelLevel {
  if (verdict.tier === 'capable') return 'frontier';
  const text = plain(prompt);
  const small =
    verdict.difficulty <= LIGHT_DIFFICULTY &&
    prompt.length <= LIGHT_LENGTH &&
    SMALL_CHANGE.some((pattern) => pattern.test(text));
  return small ? 'light' : 'mid';
}

/**
 * The level of a turn. Never below the thread's previous one: another model
 * starts without the provider's prompt cache, so reading the whole
 * conversation again costs more than the cheaper turn saves.
 */
export function chooseLevel(
  prompt: string,
  previous: AutoModelLevel | undefined,
  verdict: EngineVerdict,
): AutoModelLevel {
  const judged = judgedLevel(prompt, verdict);
  const isLower =
    previous && AUTO_MODEL_LEVELS.indexOf(previous) > AUTO_MODEL_LEVELS.indexOf(judged);
  return isLower ? previous : judged;
}

function canRun({ provider, model }: ModelChoice, { providers, unavailableModels }: Runnable) {
  return (
    providers.includes(provider) && !(provider === 'claude' && unavailableModels.includes(model))
  );
}

/**
 * The model of `level`. When the runner cannot start it, the next level up
 * that it can, then the next one down, then a provider's default model.
 */
export function modelOfLevel(
  level: AutoModelLevel,
  levels: AutoModelLevels,
  runnable: Runnable,
): ModelChoice {
  const at = AUTO_MODEL_LEVELS.indexOf(level);
  const order = [...AUTO_MODEL_LEVELS.slice(at), ...AUTO_MODEL_LEVELS.slice(0, at).reverse()];
  const choice = order.map((name) => levels[name]).find((each) => canRun(each, runnable));
  if (choice) return { ...choice };
  const provider =
    [runnable.current, ...runnable.providers].find(
      (id) => runnable.providers.includes(id) && Object.hasOwn(MODEL_REGISTRY, id),
    ) ?? DEFAULT_PROVIDER;
  // SAFETY: a key of MODEL_REGISTRY, or the default provider, is an AgentProvider.
  return { provider, model: getDefaultModel(provider as AgentProvider) };
}
