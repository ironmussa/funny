import { describe, expect, test } from 'bun:test';

import { factoryRunsSince, factoryRunsVersion } from '../contracts/factory-runs-version';

// The version reads only the JSON of the list; these fields stand for a run.
const run = (id: string, state: string) => ({ id, state });

describe('factory run list version', () => {
  test('the same list has the same version, a changed run another', () => {
    const a = [run('r1', 'merged'), run('r2', 'implementing')];
    expect(factoryRunsVersion(a)).toBe(factoryRunsVersion(structuredClone(a)));
    expect(factoryRunsVersion(a)).not.toBe(
      factoryRunsVersion([run('r1', 'merged'), run('r2', 'waiting_ci')]),
    );
    expect(factoryRunsVersion([])).not.toBe(factoryRunsVersion([run('r1', 'merged')]));
  });

  test('a caller holding the current version gets no runs, any other caller the list', () => {
    const runs = [run('r1', 'merged')];
    const first = factoryRunsSince(runs, undefined);
    expect(first.runs).toBe(runs);
    expect(factoryRunsSince(runs, first.version)).toEqual({ version: first.version, runs: null });
    expect(factoryRunsSince(runs, 'stale').runs).toBe(runs);
  });
});
