import type { DomainError } from '@funny/shared/errors';
import { rootCheckoutKey } from '@funny/shared/git-checkout';
import { err, ok, type Result, type ResultAsync } from 'neverthrow';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';
import type { CheckoutsView } from './checkouts';
import { threadCheckoutKey, threadCheckoutScope } from './keys';
import { getGitData, markPlaceChanged, nextGitSeq } from './store';

/**
 * How a view asks Git for something it then holds itself while it is open: a
 * diff, a page of history, a stash's files (openspec
 * `git-repository-per-checkout`, group 2).
 *
 * A question is named by WHERE it is about (a checkout, or a repository), not by
 * the thread or view that asks. Views that ask the same thing share the request
 * in flight and its answer, until it is `freshMs` old or the place changes
 * (`checkoutMayHaveChanged`): an answer asked for before a change is never
 * given to someone who asks after it.
 */

const FRESH_MS = 5_000;

/** The thread or the project a view shows. */
export type GitView = CheckoutsView;

interface Question<T> {
  /** Where the answer comes from; a change there makes it old. */
  place: string;
  /** What is asked there. */
  what: readonly unknown[];
  load: (signal: AbortSignal) => PromiseLike<Result<T, DomainError>> | ResultAsync<T, DomainError>;
  /** How long an answer stands for a new request; 0 shares only one in flight. */
  freshMs?: number;
}

/** An answer, with the token of the moment it was asked for. */
interface Kept<T> {
  seq: number;
  value: T;
}

interface Flight {
  readonly seq: number;
  readonly controller: AbortController;
  readonly answer: Promise<Result<unknown, DomainError>>;
  waiting: number;
  /** The place changed and it was asked for again: this answer is of no use. */
  replaced: boolean;
}

const ABORTED: DomainError = { type: 'INTERNAL', message: 'Request aborted' };

const flightsOf = new WeakMap<DataLayer, Map<string, Flight>>();

function flights(layer: DataLayer): Map<string, Flight> {
  const known = flightsOf.get(layer);
  if (known) return known;
  const created = new Map<string, Flight>();
  flightsOf.set(layer, created);
  return created;
}

const queryKeyOf = ({ place, what }: Pick<Question<unknown>, 'place' | 'what'>) =>
  ['git', 'answer', place, ...what] as const;

/** The checkout a view shows. One of a thread this session has no row of is its own. */
export function viewCheckoutKey(
  { threadId, projectModeId }: GitView,
  layer: DataLayer = getDataLayer(),
): string {
  if (!threadId) return rootCheckoutKey(projectModeId ?? '');
  const thread = readThreadRow(threadId, layer);
  return (thread && threadCheckoutKey(thread, layer.userId)) ?? `thread:${threadId}`;
}

/** Whose repository a view shows: every checkout of it has the same commits and stashes. */
export function viewRepositoryKey(
  { threadId, projectModeId }: GitView,
  layer: DataLayer = getDataLayer(),
): string {
  if (!threadId) return projectModeId ?? '';
  const thread = readThreadRow(threadId, layer);
  return thread ? threadCheckoutScope(thread, layer.userId) : `thread:${threadId}`;
}

/** The files of the checkout a view shows may have changed: ask again from now on. */
export function checkoutMayHaveChanged(view: GitView, layer: DataLayer = getDataLayer()): void {
  checkoutChanged(viewCheckoutKey(view, layer), layer);
}

/** The same, for a folder the runner named. */
export function checkoutChanged(key: string, layer: DataLayer = getDataLayer()): void {
  markPlaceChanged(getGitData(layer), key);
}

/** The kept answer, when it is at most `withinMs` old and the place did not change since. */
export function keptAnswer<T>(
  question: Pick<Question<T>, 'place' | 'what'>,
  withinMs: number,
  layer: DataLayer = getDataLayer(),
): { value: T } | undefined {
  const state = layer.queryClient.getQueryState<Kept<T>>(queryKeyOf(question));
  if (!state?.data) return undefined;
  const changedAt = getGitData(layer).changedAt.get(question.place) ?? 0;
  if (state.data.seq < changedAt || Date.now() - state.dataUpdatedAt >= withinMs) return undefined;
  return state.data;
}

function startFlight<T>(question: Question<T>, hash: string, layer: DataLayer): Flight {
  const inFlight = flights(layer);
  const controller = new AbortController();
  const seq = nextGitSeq(getGitData(layer));
  const load = async (): Promise<Result<T, DomainError>> => {
    const answer = await question.load(controller.signal);
    if (inFlight.get(hash) === flight) inFlight.delete(hash);
    if (answer.isOk() && !flight.replaced && !controller.signal.aborted && !layer.disposed) {
      const kept: Kept<T> = { seq, value: answer.value };
      layer.queryClient.setQueryData<Kept<T>>(queryKeyOf(question), kept);
    }
    return answer;
  };
  const flight: Flight = {
    seq,
    controller,
    // A microtask later, so that `flight` exists when the answer lands.
    answer: Promise.resolve().then(load),
    waiting: 0,
    replaced: false,
  };
  // Whoever waits handles a failure; with nobody waiting there is no one to tell.
  flight.answer.catch(() => inFlight.delete(hash));
  inFlight.set(hash, flight);
  return flight;
}

/** The request in flight that can answer now, or a new one in its place. */
function joinFlight<T>(question: Question<T>, hash: string, layer: DataLayer): Flight {
  const current = flights(layer).get(hash);
  const changedAt = getGitData(layer).changedAt.get(question.place) ?? 0;
  if (current && current.seq > changedAt) return current;
  if (current) {
    current.replaced = true;
    current.controller.abort();
  }
  return startFlight(question, hash, layer);
}

/**
 * Wait for the answer, or until the request is replaced. It is cancelled when
 * nobody waits for it any more.
 */
async function waitFor(
  flight: Flight,
  signal: AbortSignal | undefined,
  forget: () => void,
): Promise<Result<unknown, DomainError>> {
  flight.waiting += 1;
  let leave!: () => void;
  const left = new Promise<Result<never, DomainError>>((resolve) => {
    leave = () => resolve(err(ABORTED));
  });
  signal?.addEventListener('abort', leave, { once: true });
  // Replaced: do not wait for the old request to notice, join the new one now.
  flight.controller.signal.addEventListener('abort', leave, { once: true });
  try {
    return await Promise.race([flight.answer, left]);
  } finally {
    signal?.removeEventListener('abort', leave);
    flight.controller.signal.removeEventListener('abort', leave);
    flight.waiting -= 1;
    if (signal?.aborted && flight.waiting === 0) {
      forget();
      flight.controller.abort();
    }
  }
}

/** Ask, or share what another view asked. An aborted `signal` ends this wait only. */
export async function askGit<T>(
  question: Question<T>,
  signal?: AbortSignal,
  layer: DataLayer = getDataLayer(),
): Promise<Result<T, DomainError>> {
  const hash = JSON.stringify(queryKeyOf(question));
  for (;;) {
    if (signal?.aborted || layer.disposed) return err(ABORTED);
    const kept = keptAnswer<T>(question, question.freshMs ?? FRESH_MS, layer);
    if (kept) return ok(kept.value);
    const flight = joinFlight(question, hash, layer);
    const answer = await waitFor(flight, signal, () => {
      if (flights(layer).get(hash) === flight) flights(layer).delete(hash);
    });
    // Asked again after a change meanwhile: take that answer, not the older one.
    if (flight.replaced && !signal?.aborted) continue;
    // SAFETY: the key names one question, so its flight was started with the same T.
    return answer as Result<T, DomainError>;
  }
}
