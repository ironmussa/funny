/**
 * Guesses the language of a text from its content with VS Code's language
 * detection model, run in a Web Worker that is started on the first request.
 */
import { createClientLogger } from '@/lib/client-logger';
import { trackWorker } from '@/lib/worker-diagnostics';

// Vite's `?worker` query gives a default-exported worker constructor.
/* eslint-disable import/default */
import DetectorWorker from './detector.worker?worker';
/* eslint-enable import/default */
import type { DetectionCandidate, DetectionResponse } from './protocol';

const log = createClientLogger('language-detection');

/**
 * The model always names some language, even for `ls` output or prose, so a
 * guess counts only when it is confident AND clearly ahead of the runner-up.
 * Measured on real command output: a Markdown spec gives md 0.60 (next 0.22),
 * Python py 0.51 (next 0.04), while `ls -la` gives bat 0.42 and `git log`
 * yaml 0.45 (next 0.33).
 */
const MIN_CONFIDENCE = 0.5;
const MIN_LEAD = 0.2;
/**
 * A language the caller expects needs less: the first lines of a Markdown note
 * printed with `cat x.md` give md 0.35 (next 0.08).
 */
const MIN_HINTED_CONFIDENCE = 0.3;
const MIN_HINTED_LEAD = 0.1;
/** Labels the model mixes up: a TypeScript script gave js 0.64, ts 0.36. */
const LOOKALIKES = new Map([
  ['js', 'ts'],
  ['ts', 'js'],
]);
/** Shorter texts carry too little signal (the library's own floor). */
const MIN_CONTENT_LENGTH = 20;
/** The start of a long text is enough to tell its language. */
const MAX_SAMPLE_LENGTH = 10_000;
/** The first request also downloads the model (~1 MB). */
const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_LIMIT = 200;

export type DetectionOutcome =
  /** The model's label, a file extension such as `md`, `ts` or `sh`. */
  | { kind: 'detected'; label: string }
  /** The model ran and was not sure: treat the text as plain. */
  | { kind: 'unsure' }
  /** No model here (no Worker, or it failed to load): use another detector. */
  | { kind: 'unavailable' };

const UNSURE: DetectionOutcome = { kind: 'unsure' };
const UNAVAILABLE: DetectionOutcome = { kind: 'unavailable' };

/** Counts a language and the one it is mistaken for as one, when a single one of them is expected. */
function joinLookalikes(
  candidates: readonly DetectionCandidate[],
  hints: readonly string[],
): DetectionCandidate[] {
  const joined = new Map<string, number>();
  for (const { languageId, confidence } of candidates) {
    const lookalike = LOOKALIKES.get(languageId);
    const label =
      lookalike && hints.includes(lookalike) && !hints.includes(languageId)
        ? lookalike
        : languageId;
    joined.set(label, (joined.get(label) ?? 0) + confidence);
  }
  return [...joined].map(([languageId, confidence]) => ({ languageId, confidence }));
}

/**
 * The model's answer, or null when no candidate is confident and clearly first.
 * `hints` are the labels the caller expects: one of them needs less confidence.
 */
export function pickLanguageLabel(
  candidates: readonly DetectionCandidate[],
  hints: readonly string[] = [],
): string | null {
  const [first, second] = joinLookalikes(candidates, hints).sort(
    (a, b) => b.confidence - a.confidence,
  );
  if (!first) return null;
  const expected = hints.includes(first.languageId);
  if (first.confidence < (expected ? MIN_HINTED_CONFIDENCE : MIN_CONFIDENCE)) return null;
  const lead = first.confidence - (second?.confidence ?? 0);
  if (lead < (expected ? MIN_HINTED_LEAD : MIN_LEAD)) return null;
  return first.languageId;
}

type Pending = (response: DetectionResponse | null) => void;

let worker: Worker | null = null;
let broken = false;
let nextId = 1;
const pending = new Map<number, Pending>();
const cache = new Map<string, Promise<DetectionOutcome>>();

function failAll(reason: string) {
  broken = true;
  log.warn('language detection unavailable', { reason });
  worker?.terminate();
  worker = null;
  for (const settle of pending.values()) settle(null);
  pending.clear();
}

function getWorker(): Worker | null {
  if (broken) return null;
  if (worker) return worker;
  if (typeof Worker === 'undefined') {
    broken = true;
    return null;
  }
  try {
    const created = trackWorker('language-detection', new DetectorWorker());
    created.addEventListener('message', (event: MessageEvent<DetectionResponse>) => {
      const settle = pending.get(event.data.id);
      if (!settle) return;
      pending.delete(event.data.id);
      settle(event.data);
    });
    created.addEventListener('error', (event) => failAll(event.message || 'worker error'));
    worker = created;
    return created;
  } catch (error) {
    failAll(String(error));
    return null;
  }
}

function request(content: string, hints: readonly string[]): Promise<DetectionOutcome> {
  const target = getWorker();
  if (!target) return Promise.resolve(UNAVAILABLE);
  const id = nextId++;
  return new Promise<DetectionOutcome>((resolve) => {
    const timer = setTimeout(() => {
      if (pending.delete(id)) resolve(UNSURE);
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, (response) => {
      clearTimeout(timer);
      if (!response) return resolve(UNAVAILABLE);
      if ('error' in response) {
        log.warn('language detection failed', { error: response.error });
        return resolve(UNSURE);
      }
      const label = pickLanguageLabel(response.results, hints);
      resolve(label ? { kind: 'detected', label } : UNSURE);
    });
    try {
      target.postMessage({ id, content });
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      failAll(String(error));
      resolve(UNAVAILABLE);
    }
  });
}

/** Guess the language of `content`; the same text and hints are asked of the model once. */
export function detectLanguageLabel(
  content: string,
  hints: readonly string[] = [],
): Promise<DetectionOutcome> {
  const sample = content.length > MAX_SAMPLE_LENGTH ? content.slice(0, MAX_SAMPLE_LENGTH) : content;
  if (sample.trim().length < MIN_CONTENT_LENGTH) return Promise.resolve(UNSURE);
  const key = `${hints.join()}\n${sample}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const outcome = request(sample, hints);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, outcome);
  return outcome;
}
