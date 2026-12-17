import { describe, expect, test } from 'bun:test';

import {
  classify,
  EXCEPTIONS,
  findCycle,
  hostLeaks,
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

const reasonOf = (file: string, spec: string) =>
  classify(
    placeOf(`${FACTORY}/${file}`, modules),
    targetOf(`${FACTORY}/${file}`, spec, modules),
    modules,
  );

describe('fitness:factory-modules — places', () => {
  test('a file in a module folder', () => {
    expect(placeOf(`${FACTORY}/queue/store/drizzle.ts`, modules)).toEqual({
      kind: 'module',
      module: 'queue',
      file: 'store/drizzle',
    });
  });

  test('a root file and an undeclared folder are unplaced', () => {
    expect(placeOf(`${FACTORY}/factory-new.ts`, modules).kind).toBe('unplaced');
    expect(placeOf(`${FACTORY}/reports/summary.ts`, modules).kind).toBe('unplaced');
  });

  test('the database layer and a server service', () => {
    expect(targetOf(`${FACTORY}/queue/a.ts`, '../../../db/schema.js', modules)).toEqual({
      kind: 'db',
    });
    expect(targetOf(`${FACTORY}/queue/a.ts`, 'drizzle-orm', modules)).toEqual({
      kind: 'db',
    });
    expect(targetOf(`${FACTORY}/queue/a.ts`, '../../github-app/token-issuer.js', modules)).toEqual({
      kind: 'service',
      service: 'github-app',
    });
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
    ['hub/a.ts', '../../runner-manager.js'],
  ])('allows %s → %s', (file, spec) => {
    expect(reasonOf(file, spec)).toBeNull();
  });

  test.each([
    ['queue/a.ts', '../leaf/a.js', 'import leaf through its index, not a'],
    ['leaf/a.ts', '../queue/index.js', 'leaf must not import queue'],
    ['queue/a.ts', '../../../db/index.js', 'queue must not import the database layer'],
    ['queue/a.ts', 'drizzle-orm', 'queue must not import the database layer'],
    ['queue/a.ts', '../../runner-manager.js', 'queue must not import services/runner-manager'],
  ])('rejects %s → %s', (file, spec, reason) => {
    expect(reasonOf(file, spec)).toBe(reason);
  });

  test('a type-only import is an import', () => {
    // The scanner reads the specifier; `import type` reaches `classify` like any other.
    expect(reasonOf('leaf/a.ts', '../hub/index.js')).toBe('leaf must not import hub');
  });

  test('the rest of the server imports a module through its index only', () => {
    const from = placeOf('packages/server/src/trpc/ports/factory.ts', modules);
    const index = targetOf(
      'packages/server/src/trpc/ports/factory.ts',
      '../../services/factory/queue/index.js',
      modules,
    );
    const inner = targetOf(
      'packages/server/src/trpc/ports/factory.ts',
      '../../services/factory/queue/a.js',
      modules,
    );
    expect(classify(from, index, modules)).toBeNull();
    expect(classify(from, inner, modules)).toBe('import queue through its index, not a');
  });
});

describe('fitness:factory-modules — roles and engine (openspec factory-role-runner)', () => {
  test('the table declares no exception', () => {
    expect(EXCEPTIONS).toEqual([]);
  });

  test('roles imports nothing of engine, which reaches roles through its index', () => {
    expect(MODULES.roles?.imports).not.toContain('engine');
    expect(MODULES.engine?.imports).toContain('roles');
    const role = placeOf(`${FACTORY}/roles/factory-triage.ts`);
    const engine = placeOf(`${FACTORY}/engine/factory-watcher.ts`);
    const engineFile = targetOf(
      `${FACTORY}/roles/factory-triage.ts`,
      '../engine/factory-thread-waits.js',
    );
    const roleFile = targetOf(`${FACTORY}/engine/factory-watcher.ts`, '../roles/factory-triage.js');
    const roleIndex = targetOf(`${FACTORY}/engine/factory-watcher.ts`, '../roles/index.js');
    expect(classify(role, engineFile)).toBe(
      'import engine through its index, not factory-thread-waits',
    );
    expect(classify(role, targetOf(`${FACTORY}/roles/x.ts`, '../engine/index.js'))).toBe(
      'roles must not import engine',
    );
    expect(classify(engine, roleFile)).toBe('import roles through its index, not factory-triage');
    expect(classify(engine, roleIndex)).toBeNull();
  });

  test('both reach the role runner through its index', () => {
    const runner = targetOf(`${FACTORY}/roles/x.ts`, '../role-runner/index.js');
    expect(classify(placeOf(`${FACTORY}/roles/x.ts`), runner)).toBeNull();
    expect(classify(placeOf(`${FACTORY}/engine/x.ts`), runner)).toBeNull();
    expect(MODULES['role-runner']).toEqual({ imports: [], db: false, services: [] });
  });
});

describe('fitness:factory-modules — durability (openspec factory-outcomes-over-time)', () => {
  test('no gate reads a durability result: landing and admission may not import it', () => {
    const store = targetOf(`${FACTORY}/landing/x.ts`, '../durability/index.js');
    expect(classify(placeOf(`${FACTORY}/landing/x.ts`), store)).toBe(
      'landing must not import durability',
    );
    expect(
      classify(
        placeOf(`${FACTORY}/admission/x.ts`),
        targetOf(`${FACTORY}/admission/x.ts`, '../durability/index.js'),
      ),
    ).toBe('admission must not import durability');
    expect(
      classify(
        placeOf(`${FACTORY}/engine/x.ts`),
        targetOf(`${FACTORY}/engine/x.ts`, '../durability/index.js'),
      ),
    ).toBeNull();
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

  test('the real table is sound, and every exception names declared modules', () => {
    expect(tableProblems(MODULES)).toEqual([]);
    for (const { between } of EXCEPTIONS) {
      for (const module of between) expect(MODULES[module]).toBeDefined();
    }
  });
});

describe('fitness:factory-modules — only the adapter knows the host', () => {
  const leaksOf = (file: string, source: string) =>
    hostLeaks(placeOf(`${FACTORY}/${file}`), source).map((leak) => `${leak.line}: ${leak.text}`);

  test("a rule that imports the host's client package is reported, type-only too", () => {
    expect(
      leaksOf(
        'landing/factory-merge-queue.ts',
        "import type { CiState } from '@funny/core/github-app';\n",
      ),
    ).toEqual(['1: @funny/core/github-app']);
  });

  test('a rule that names a host-specific identifier is reported with its line', () => {
    expect(
      leaksOf('engine/factory-queue.ts', 'const a = 1;\nlet error: GithubCallError;\n'),
    ).toEqual(['2: GithubCallError']);
  });

  test("the host's name in a comment or a string is not an identifier", () => {
    expect(
      leaksOf(
        'landing/factory-merge-lane.ts',
        "// GithubCallError is the adapter's\nconst text = 'GithubApp is not installed';\n",
      ),
    ).toEqual([]);
  });

  test('the adapter may import the client and name its types', () => {
    expect(
      leaksOf(
        'github/factory-github.ts',
        "import type { GithubCallError } from '@funny/core/github-app';\n",
      ),
    ).toEqual([]);
  });

  test('a test file is exempt', () => {
    expect(
      leaksOf(
        'landing/factory-merge-queue.test.ts',
        "import type { GithubCallError } from '@funny/core/github-app';\n",
      ),
    ).toEqual([]);
  });

  test('only the engine, which picks the adapter, may import it', () => {
    for (const [name, rule] of Object.entries(MODULES)) {
      if (name !== 'engine') expect(rule.imports).not.toContain('github');
    }
    expect(MODULES.engine.imports).toContain('github');
    expect(MODULES.host.imports).toEqual([]);
  });
});
