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
 * ordinary work described in few words ("fix the login"). The strong level also
 * takes what the engine missed: it scores short descriptions of hard problems low.
 */
import type { AgentModel } from '@funny/shared';
import {
  AUTO_MODEL_LEVELS,
  canRunChoice,
  fallbackChoice,
  type AutoModelLevel,
  type AutoModelLevels,
  type ModelChoice,
  type Runnable,
} from '@funny/shared/contracts/auto-model';
import { isModelForProvider } from '@funny/shared/models';

import type { EngineVerdict } from './protocol.js';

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
  /\b(remove|delete|quita\w*|elimina\w*|borra\w*)\b.*\b(unused|sin usar|imports?|console\.log|comment|comentario)\b/,
  /\b(add|agrega|anade|pon)\b.*(\.gitignore|\.env\b)/,
  /\b(bump|sube|subir|ponle)\b.*\b\d+\.\d+/,
  /\b(translate|traduce)\b.*\b(text|label|texto|etiqueta)\b/,
  /\b(change|set|cambia\w*|pon|ajusta\w*)\b.*\b(padding|margin|margen|font size|tamano de (la )?letra|width|height|ancho|alto)\b/,
];

/** Problems that are hard however few words describe them, in English and Spanish, without accents. */
const HARD_PROBLEM = [
  // Concurrency
  /\b(race conditions?|data races?|deadlocks?|condicion(es)? de carrera|interbloqueos?)\b/,
  /\b(twice|duplicated?|dos veces|duplicad[oa]s?)\b.*\b(workers?|jobs?|queue|cola|concurren\w+)\b/,
  /\b(workers?|jobs?|queue|cola|concurren\w+)\b.*\b(twice|duplicated?|dos veces|duplicad[oa]s?)\b/,
  // Failures that come and go
  /\b(flaky|intermittent\w*|sporadic\w*|intermitentes?|esporadic\w*)\b/,
  /\b(fails?|crash\w*|hangs?|falla\w*|cuelga\w*|cae|caen)\b.*\b(sometimes|randomly|a veces|de vez en cuando|al azar)\b/,
  /\b(sometimes|randomly|a veces|de vez en cuando|al azar)\b.*\b(fails?|crash\w*|hangs?|falla\w*|cuelga\w*|cae|caen)\b/,
  // Nobody can explain it, or it only happens out of reach
  /\b(nobody|no one|no-one) (knows|can (say|tell|explain)|understands) why\b/,
  /\b(nadie (sabe|entiende)|no (sabemos|entendemos)) (por ?que|como)\b/,
  /\b((can't|cannot|can not|never managed to|unable to) reproduce|no (podemos|puedo|logramos|logro|consigo|conseguimos) reproducir\w*)\b/,
  /\b(no (clear )?pattern|no hay (un |ningun )?patron|sin patron)\b/,
  /\b(only|solo) (happens? |fails? |pasa |falla |ocurre )?(in|on|en) (prod|production|produccion|ci)\b/,
  /\b(root cause|causa raiz)\b/,
  // Memory
  /\b(memory leaks?|out of memory|fugas? de memoria)\b/,
  /\b(memory|memoria)\b.*\b(grows?|growing|crece|creciendo|sube)\b/,
  // Changes to a system that must keep running
  /\b(zero|without|no)[ -](any )?downtime\b/,
  /\b(sin ventana|without a|no) (de )?(mantenimiento|maintenance window)\b/,
  /\bsin (downtime|caidas?|interrupcion\w*|parar (el|la|los|las)|tirar (el|la|los|las))\b/,
  /\b(monolith|monolito|microservic\w+|microservicios?)\b/,
  // Design, scale and security
  /\b(redesign|rearchitect|redisena\w*|replantea\w*)\b.*\b(schema|database|architecture|system|esquema|base de datos|arquitectura|sistema)\b/,
  /\b(millions?|billions?|millones)\b.*\b(rows?|records?|users?|events?|filas|registros|usuarios|eventos)\b/,
  /\b(vulnerabilit\w+|vulnerabilidad\w*|threat model\w*|modelo de amenazas)\b/,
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
export function levelOfModel(
  { provider, model }: ModelChoice,
  levels: AutoModelLevels,
): AutoModelLevel | undefined {
  // Several providers have a model of the same name (`default`).
  const set = [...AUTO_MODEL_LEVELS]
    .reverse()
    .find((level) => levels[level].provider === provider && levels[level].model === model);
  if (set) return set;
  if (provider !== 'claude') return undefined;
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
  if (small) return 'light';
  return HARD_PROBLEM.some((pattern) => pattern.test(text)) ? 'frontier' : 'mid';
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

/**
 * The model of `level`. When the runner cannot start it, the next level up
 * that it can, then the next one down, then any model it can. Null when there is none.
 */
export function modelOfLevel(
  level: AutoModelLevel,
  levels: AutoModelLevels,
  runnable: Runnable,
): ModelChoice | null {
  const at = AUTO_MODEL_LEVELS.indexOf(level);
  const order = [...AUTO_MODEL_LEVELS.slice(at), ...AUTO_MODEL_LEVELS.slice(0, at).reverse()];
  const choice = order.map((name) => levels[name]).find((each) => canRunChoice(each, runnable));
  return choice ? { ...choice } : fallbackChoice(runnable);
}
