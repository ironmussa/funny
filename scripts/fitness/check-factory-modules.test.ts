import { describe, expect, test } from 'bun:test';

import {
  classify,
  EXCEPTIONS,
  findCycle,
  LEGACY_ROOT,
  MODULES,
  placeOf,
  tableProblems,
  targetOf,
  type ModuleTable,
} from './check-factory-modules';

const FACTORY = 'packages/server/src/services/factory';

const modules: ModuleTable = {
  leaf: { imports: [], db: false, services: [] },
  queue: { imports: ['leaf'], db: false, dbOnly: ['store/'], services: ['activities'] },
  hub: { imports: ['leaf', 'queue'], db: true, services: ['*'] },
};
const legacy = { 'factory-old.ts': 'hub', 'factory-old-dir/': 'hub' };

const reasonOf = (file: string, spec: string) =>
  classify(
    placeOf(`${FACTORY}/${file}`, modules, legacy),
    targetOf(`${FACTORY}/${file}`, spec, modules, legacy),
    modules,
  );

describe('fitness:factory-modules — places', () => {
  test('a file in a module folder', () => {
    expect(placeOf(`${FACTORY}/queue/store/drizzle.ts`, modules, legacy)).toEqual({
      kind: 'module',
      module: 'queue',
      file: 'store/drizzle',
    });
  });

  test('a listed root file and a listed folder are legacy, with their module', () => {
    expect(placeOf(`${FACTORY}/factory-old.ts`, modules, legacy)).toMatchObject({
      kind: 'legacy',
      module: 'hub',
    });
    expect(placeOf(`${FACTORY}/factory-old-dir/core.ts`, modules, legacy)).toMatchObject({
      kind: 'legacy',
      module: 'hub',
    });
  });

  test('an unlisted root file and an undeclared folder are unplaced', () => {
    expect(placeOf(`${FACTORY}/factory-new.ts`, modules, legacy).kind).toBe('unplaced');
    expect(placeOf(`${FACTORY}/reports/summary.ts`, modules, legacy).kind).toBe('unplaced');
  });

  test('the database layer and a server service', () => {
    expect(targetOf(`${FACTORY}/queue/a.ts`, '../../../db/schema.js', modules, legacy)).toEqual({
      kind: 'db',
    });
    expect(targetOf(`${FACTORY}/queue/a.ts`, 'drizzle-orm', modules, legacy)).toEqual({
      kind: 'db',
    });
    expect(
      targetOf(`${FACTORY}/queue/a.ts`, '../../github-app/token-issuer.js', modules, legacy),
    ).toEqual({ kind: 'service', service: 'github-app' });
  });
});

describe('fitness:factory-modules — imports', () => {
  test.each([
    ['leaf/a.ts', './b.js'],
    ['queue/a.ts', '../leaf/index.js'],
    ['queue/store/drizzle.ts', '../../../../db/index.js'],
    ['queue/a.ts', '../../activities/server-activities.js'],
    ['queue/a.ts', '../../../lib/logger.js'],
    ['queue/a.ts', '@funny/core/github-app'],
    ['hub/a.ts', '../factory-old.js'],
    ['hub/a.ts', '../../runner-manager.js'],
  ])('allows %s → %s', (file, spec) => {
    expect(reasonOf(file, spec)).toBeNull();
  });

  test.each([
    ['queue/a.ts', '../leaf/a.js', 'import leaf through its index, not a'],
    ['leaf/a.ts', '../queue/index.js', 'leaf must not import queue'],
    ['leaf/a.ts', '../factory-old.js', 'leaf must not import hub'],
    ['queue/a.ts', '../../../db/index.js', 'queue must not import the database layer'],
    ['queue/a.ts', 'drizzle-orm', 'queue must not import the database layer'],
    ['queue/a.ts', '../../runner-manager.js', 'queue must not import services/runner-manager'],
    ['factory-old.ts', './queue/a.js', 'import queue through its index, not a'],
  ])('rejects %s → %s', (file, spec, reason) => {
    expect(reasonOf(file, spec)).toBe(reason);
  });

  test('a type-only import is an import', () => {
    // The scanner reads the specifier; `import type` reaches `classify` like any other.
    expect(reasonOf('leaf/a.ts', '../hub/index.js')).toBe('leaf must not import hub');
  });

  test('the rest of the server imports a module through its index only', () => {
    const from = placeOf('packages/server/src/trpc/ports/factory.ts', modules, legacy);
    const index = targetOf(
      'packages/server/src/trpc/ports/factory.ts',
      '../../services/factory/queue/index.js',
      modules,
      legacy,
    );
    const inner = targetOf(
      'packages/server/src/trpc/ports/factory.ts',
      '../../services/factory/queue/a.js',
      modules,
      legacy,
    );
    expect(classify(from, index, modules)).toBeNull();
    expect(classify(from, inner, modules)).toBe('import queue through its index, not a');
  });
});

describe('fitness:factory-modules — the table', () => {
  test('a cycle is found and named', () => {
    const cyclic = { ...modules, leaf: { imports: ['hub'], db: false, services: [] } };
    expect(findCycle(cyclic)).toEqual(['leaf', 'hub', 'leaf']);
    expect(tableProblems(cyclic).some((p) => p.includes('cycle'))).toBe(true);
  });

  test('an unknown module on a row is a problem', () => {
    const broken = { ...modules, leaf: { imports: ['nowhere'], db: false, services: [] } };
    expect(tableProblems(broken)).toContain('leaf lists the unknown module nowhere');
  });

  test('the real table is sound, and every legacy file names a declared module', () => {
    expect(tableProblems(MODULES)).toEqual([]);
    for (const module of Object.values(LEGACY_ROOT)) expect(MODULES[module]).toBeDefined();
    for (const { between } of EXCEPTIONS) {
      for (const module of between) expect(MODULES[module]).toBeDefined();
    }
  });
});
