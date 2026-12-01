import { describe, expect, test } from 'bun:test';

import { classify } from './check-factory-run-vocabulary';

const file = 'packages/client/src/lib/x.ts';

describe('fitness:factory-run-vocabulary', () => {
  test.each([
    'if (run.reason?.kind === "high-risk") return;',
    '// run.failureReason used to be compared here',
    "type R = Pick<FactoryRun, 'reason'>;",
    "const S: ReadonlySet<FactoryRun['state']> = new Set(FACTORY_RUN_IN_FLIGHT_STATES);",
    "// factory-vocabulary-allow: a layout choice\nconst S: ReadonlySet<FactoryRun['state']> = new Set(['working']);",
    "const T: ReadonlySet<ThreadStatus> = new Set(['running']);",
  ])('allows %s', (source) => {
    expect(classify(file, source)).toEqual([]);
  });

  test.each([
    "if (run.failureReason === 'high risk') return;",
    'const text = run?.failureReason ?? "";',
    "const S: ReadonlySet<FactoryRun['state']> = new Set(['merged', 'stopped']);",
    "const S = new Set<FactoryRun['state']>([\n  'failed',\n]);",
    "const S: Set<FactoryRunState> = new Set([\n  'failed',\n]);",
  ])('refuses %s', (source) => {
    expect(classify(file, source)).toHaveLength(1);
  });

  test('the test fixture builder may read the stored reason', () => {
    expect(
      classify('packages/client/src/data/factory/testing.ts', 'decode(run.failureReason)'),
    ).toEqual([]);
  });

  test('a violation names the line it is on', () => {
    const [first] = classify(file, 'const a = 1;\n\nconst b = run.failureReason;');
    expect(first?.startsWith(`${file}:3:`)).toBe(true);
  });
});
