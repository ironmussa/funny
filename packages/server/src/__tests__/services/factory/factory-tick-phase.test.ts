import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';

import { log } from '../../../lib/logger.js';
import type { TickPhase } from '../../../services/factory/engine/factory-watcher-state.js';
import { runTick, enterTickPhase } from '../../../services/factory/engine/factory-watcher-tick.js';

const ticking = () => ({ busy: new Set<string>(), tickPhases: new Map<string, TickPhase>() });
const START = Date.parse('2026-12-14T07:39:00.000Z');

afterEach(() => setSystemTime());

describe('a factory tick', () => {
  // On 2026-12-14 a tick hung for five minutes and the log only said "tick skipped".
  test('a skipped tick says which part of the running one is slow, and for how long', async () => {
    const info = spyOn(log, 'info').mockImplementation(() => log);
    const w = ticking();
    let release = () => {};
    setSystemTime(new Date(START));
    const running = runTick(w, 'f1', async () => {
      enterTickPhase(w, 'f1', 'resume runs');
      await new Promise<void>((resolve) => (release = resolve));
    });
    let fired = false;
    setSystemTime(new Date(START + 120_000));
    await runTick(w, 'f1', async () => {
      fired = true;
    });
    expect(fired).toBe(false);
    expect(info).toHaveBeenCalledWith(
      'Issue factory tick skipped: the previous tick is still running',
      expect.objectContaining({ phase: 'resume runs', phaseMs: 120_000, tickMs: 120_000 }),
    );

    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    release();
    await running;
    expect(warn).toHaveBeenCalledWith(
      'Issue factory tick was slow',
      expect.objectContaining({ lastPhase: 'resume runs', tickMs: 120_000 }),
    );
    expect(w.busy.size + w.tickPhases.size).toBe(0);
    info.mockRestore();
    warn.mockRestore();
  });

  // Regression: a change of a run between two ticks noted a phase, and the next
  // tick counted the idle minute before it: "slow" ticks of 85 s that took 25.
  test('a tick starts its own clock, whatever was noted before it', async () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    const w = ticking();
    setSystemTime(new Date(START));
    enterTickPhase(w, 'f1', 'run wakes');
    setSystemTime(new Date(START + 55_000));
    await runTick(w, 'f1', async () => {
      setSystemTime(new Date(START + 65_000));
    });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test('a tick that throws is logged with its part and frees the factory', async () => {
    const error = spyOn(log, 'error').mockImplementation(() => log);
    const w = ticking();
    await runTick(w, 'f1', async () => {
      enterTickPhase(w, 'f1', 'admission');
      throw new Error('boom');
    });
    expect(error).toHaveBeenCalledWith(
      'Issue factory tick failed',
      expect.objectContaining({ phase: 'admission', error: 'boom' }),
    );
    expect(w.busy.has('f1')).toBe(false);
    error.mockRestore();
  });
});
