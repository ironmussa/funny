/**
 * Responses about a thread arrive late, between the user's changes and the
 * events of its run: one that started before a change, or before the run ended,
 * reverts neither.
 */
import { describe, expect, test } from 'bun:test';

import type { Thread } from '@funny/shared';
import * as fc from 'fast-check';

import { createDataLayer } from '@/data/data-layer';
import { getThreadsData } from '@/data/threads/store';
import { buildThread } from '@/data/threads/testing';

const row = (fields: Partial<Thread> = {}): Thread =>
  buildThread({
    id: 't',
    projectId: 'p1',
    title: 'first',
    mode: 'local',
    status: 'running',
    stage: 'backlog',
    cost: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...fields,
  });

const step = fc.oneof(
  fc.record({ kind: fc.constant('ask' as const) }),
  fc.record({ kind: fc.constant('answer' as const), nth: fc.nat(3) }),
  fc.record({ kind: fc.constant('rename' as const), title: fc.string({ maxLength: 4 }) }),
  fc.record({ kind: fc.constant('pin' as const), pinned: fc.boolean() }),
  fc.record({ kind: fc.constant('end-run' as const) }),
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

/** Play `steps` against a server that has every change, checking the client's row after each. */
function play(steps: readonly Step[]) {
  const data = getThreadsData(createDataLayer({ userId: 'u1' }));
  let server = row();
  let minute = 0;
  const pending: { startedSeq: number; answer: Thread }[] = [];
  data.importRows([server]);

  const ask = () => pending.push({ startedSeq: data.beginRequest(), answer: { ...server } });
  /** One of the requests on their way, not always the oldest. */
  const answer = (nth = 0) => {
    const [request] = pending.splice(nth % Math.max(1, pending.length), 1);
    if (!request) return;
    data.upsertFromServer([request.answer], request.startedSeq);
  };
  const change = (fields: Partial<Thread>) => {
    minute += 1;
    server = { ...server, ...fields, updatedAt: new Date(minute * 60_000 + 2e12).toISOString() };
  };
  const apply = (current: Step) => {
    if (current.kind === 'ask') ask();
    else if (current.kind === 'answer') answer(current.nth);
    else if (current.kind === 'end-run') {
      if (server.status !== 'running') return;
      change({ status: 'completed' });
      data.patchSynced('t', (held) => ({ ...held, status: 'completed' }));
    } else {
      const fields =
        current.kind === 'rename' ? { title: current.title } : { pinned: current.pinned };
      change(fields);
      data.confirmWrite('t', fields);
    }
  };
  const matches = () => {
    const held = data.getSynced('t');
    expect([held?.title, !!held?.pinned, held?.status]).toEqual([
      server.title,
      !!server.pinned,
      server.status,
    ]);
  };

  for (const current of steps) {
    apply(current);
    matches();
  }
  // What is still on its way, and then a request that starts now.
  while (pending.length > 0) {
    answer();
    matches();
  }
  ask();
  answer();
  expect(data.getSynced('t')).toEqual(server);
}

describe('late responses', () => {
  test("none reverts the user's change or a run that ended", () => {
    fc.assert(fc.property(fc.array(step, { maxLength: 25 }), play), { numRuns: 500 });
  });

  test('one that a newer response overtook does not revert the change', () => {
    const data = getThreadsData(createDataLayer({ userId: 'u1' }));
    data.importRows([row()]);
    const before = data.beginRequest();
    data.confirmWrite('t', { pinned: true });
    const after = data.beginRequest();
    data.upsertFromServer([row({ pinned: true })], after);
    data.upsertFromServer([row()], before);
    expect(data.getSynced('t')?.pinned).toBe(true);
  });

  test('another client may start the thread again: a newer active row is taken', () => {
    const data = getThreadsData(createDataLayer({ userId: 'u1' }));
    data.importRows([row()]);
    data.patchSynced('t', (held) => ({ ...held, status: 'completed' }));
    const seq = data.beginRequest();
    data.upsertFromServer([row({ updatedAt: '2026-01-02T00:00:00.000Z' })], seq);
    expect(data.getSynced('t')?.status).toBe('running');
  });

  test('a row that is new to the client is taken as it is', () => {
    const data = getThreadsData(createDataLayer({ userId: 'u1' }));
    const incoming = row();
    data.upsertFromServer([incoming], data.beginRequest());
    expect(data.getSynced('t')).toEqual(incoming);
  });

  test('a field the server no longer sends is dropped', () => {
    const data = getThreadsData(createDataLayer({ userId: 'u1' }));
    data.importRows([row({ completedAt: '2026-01-01T00:00:00.000Z' })]);
    data.upsertFromServer([row()], data.beginRequest());
    expect(data.getSynced('t')).not.toHaveProperty('completedAt');
  });
});
