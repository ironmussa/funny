import { describe, expect, test } from 'bun:test';

import { applyFactoryRunsChanges, FactoryRunsMemory } from '../contracts/factory-runs-version';

// The version reads only the JSON of the list; these fields stand for a run.
const run = (id: string, state: string) => ({ id, state });

describe('factory run list since a version', () => {
  test('a caller holding the current version gets no runs', () => {
    const memory = new FactoryRunsMemory();
    const runs = [run('r1', 'merged'), run('r2', 'implementing')];
    const { version, runs: first } = memory.answer('u p', runs, { changes: true });
    expect(first).toBe(runs);
    expect(memory.answer('u p', structuredClone(runs), { version, changes: true })).toEqual({
      version,
      runs: null,
    });
  });

  test('a changed list answers only its new and changed runs, and what is left in order', () => {
    const memory = new FactoryRunsMemory();
    const held = [run('r1', 'merged'), run('r2', 'implementing'), run('r3', 'failed')];
    const { version } = memory.answer('u p', held, { changes: true });
    const now = [run('r4', 'queued'), run('r2', 'waiting_ci'), run('r1', 'merged')];

    const answer = memory.answer('u p', now, { version, changes: true });
    expect(answer.runs).toBeNull();
    expect(answer.changes).toEqual({
      ids: ['r4', 'r2', 'r1'],
      runs: [run('r4', 'queued'), run('r2', 'waiting_ci')],
    });
    const applied = applyFactoryRunsChanges(held, answer.changes!);
    expect(applied).toEqual(now);
    expect(applied?.[2]).toBe(held[0]!); // an unchanged run keeps its reference
  });

  test('a list in another order is another version', () => {
    const memory = new FactoryRunsMemory();
    const a = run('r1', 'merged');
    const b = run('r2', 'merged');
    const { version } = memory.answer('u p', [a, b], { changes: true });
    expect(memory.answer('u p', [b, a], { version, changes: true }).changes).toEqual({
      ids: ['r2', 'r1'],
      runs: [],
    });
  });

  test('an unknown version, or one of another reader, gets the whole list', () => {
    const memory = new FactoryRunsMemory(1);
    const old = [run('r1', 'queued')];
    const { version } = memory.answer('u p', old, { changes: true });
    const now = [run('r1', 'merged')];
    expect(memory.answer('other p', now, { version, changes: true }).runs).toBe(now);
    // That answer took the only place: the first version is forgotten.
    expect(memory.answer('u p', now, { version, changes: true }).runs).toBe(now);
    expect(memory.answer('u p', now, { version: 'made-up', changes: true }).runs).toBe(now);
  });

  test('a client that does not know changes gets the whole list', () => {
    const memory = new FactoryRunsMemory();
    const { version } = memory.answer('u p', [run('r1', 'queued')], { changes: true });
    const now = [run('r1', 'merged')];
    expect(memory.answer('u p', now, { version })).toEqual({
      version: expect.any(String),
      runs: now,
    });
  });

  test('changes that do not fit the held list are refused', () => {
    expect(applyFactoryRunsChanges([], { ids: ['r1'], runs: [] })).toBeNull();
  });
});
