/**
 * A preparing run's wait (openspec worktree-setup-queue, D9): it says where
 * its setup stands while its held thread is set up, takes a slot once the
 * worktree is ready, and fails with the setup's reason when it failed.
 */
import { describe, expect, test } from 'bun:test';

import { waitForSlot } from '../../../services/factory/engine/factory-action-provider/preparing.js';
import type {
  PreparationLook,
  WorktreePreparation,
} from '../../../services/factory/engine/factory-step-capabilities/index.js';
import { admissionSlots } from '../../../services/factory/engine/factory-watcher-admission.js';

/** A preparation that answers `looks` in turn and `slots` to each take, recording what the run said. */
function preparation(looks: PreparationLook[], slots: Array<'taken' | 'busy' | 'gone'> = []) {
  const said: string[] = [];
  let adopted = false;
  let takes = 0;
  const prep: WorktreePreparation = {
    look: async () => looks.shift() ?? { kind: 'missing' },
    note: async (reason) => void said.push(reason),
    takeSlot: async () => {
      takes += 1;
      return slots.shift() ?? 'busy';
    },
    adoptStarted: async () => {
      adopted = true;
    },
    pause: async () => {},
  };
  return { prep, said, adopted: () => adopted, takes: () => takes };
}

const run = (prep: WorktreePreparation) => waitForSlot(prep, 't-1', new AbortController().signal);

describe('waitForSlot', () => {
  test('says its queue place while set up, then waits for a slot, then takes it', async () => {
    const { prep, said, takes } = preparation(
      [
        { kind: 'setting-up', setup: { phase: 'queued', queue: 'setup', position: 2 } },
        { kind: 'setting-up', setup: { phase: 'queued', queue: 'setup', position: 1 } },
        { kind: 'setting-up', setup: { phase: 'running' } },
        { kind: 'ready' },
        { kind: 'ready' },
      ],
      ['busy', 'taken'],
    );
    expect(await run(prep)).toEqual({ kind: 'taken' });
    expect(said).toEqual([
      'preparing the worktree, place 2 in the setup queue',
      'preparing the worktree, place 1 in the setup queue',
      'preparing the worktree',
      'worktree ready, waiting for a free slot',
    ]);
    expect(takes()).toBe(2);
  });

  test('a failed setup fails the step with its reason, and takes no slot', async () => {
    const { prep, takes } = preparation([
      { kind: 'failed', reason: 'Worktree setup failed: "bun install": timed out' },
    ]);
    expect(await run(prep)).toEqual({
      kind: 'failed',
      error: 'The agent thread failed: Worktree setup failed: "bun install": timed out',
    });
    expect(takes()).toBe(0);
  });

  test('an agent the runner started itself is adopted without a slot check', async () => {
    const { prep, adopted, takes } = preparation([{ kind: 'started' }]);
    expect(await run(prep)).toEqual({ kind: 'started' });
    expect(adopted()).toBe(true);
    expect(takes()).toBe(0);
  });

  test('a setup the runner lost (it restarted) fails after a few looks', async () => {
    const lost: PreparationLook = { kind: 'setting-up', setup: { phase: 'unknown' } };
    const { prep } = preparation([lost, lost, lost]);
    const outcome = await run(prep);
    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' && outcome.error).toContain('runner restarted');
  });

  test('a runner that cannot answer (offline) keeps the run waiting', async () => {
    const { prep } = preparation(
      [
        { kind: 'setting-up', setup: null },
        { kind: 'setting-up', setup: null },
        { kind: 'setting-up', setup: null },
        { kind: 'ready' },
      ],
      ['taken'],
    );
    expect(await run(prep)).toEqual({ kind: 'taken' });
  });

  test('a run stopped meanwhile stops waiting', async () => {
    const { prep } = preparation([{ kind: 'ready' }], ['gone']);
    expect((await run(prep)).kind).toBe('failed');
    const controller = new AbortController();
    controller.abort();
    expect((await waitForSlot(prep, 't-1', controller.signal)).kind).toBe('failed');
  });
});

describe('admissionSlots (worktree-setup-queue, D10)', () => {
  test('a slot a ready preparing run will take is not free for a new admission', () => {
    expect(admissionSlots(2, 1, { preparing: 1, ready: 1 })).toBe(0);
    expect(admissionSlots(2, 1, { preparing: 1, ready: 0 })).toBe(1);
  });

  test('at most max runs prepare at once', () => {
    // Two hold slots, two prepare: nothing more until one moves on.
    expect(admissionSlots(2, 2, { preparing: 2, ready: 0 })).toBe(0);
    // No slot holders and max preparing: the budget still allows max more.
    expect(admissionSlots(2, 0, { preparing: 2, ready: 0 })).toBe(2);
    expect(admissionSlots(2, 0, { preparing: 3, ready: 0 })).toBe(1);
  });

  test('without preparing runs it is max minus the slot holders', () => {
    expect(admissionSlots(5, 3, { preparing: 0, ready: 0 })).toBe(2);
    expect(admissionSlots(5, 6, { preparing: 0, ready: 0 })).toBe(0);
  });
});
