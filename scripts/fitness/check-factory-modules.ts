#!/usr/bin/env bun
/**
 * Fitness function: the issue factory's modules
 * (`packages/server/src/services/factory/<module>/`, openspec
 * `factory-module-boundaries`).
 *
 * Rules:
 *  - Every source file of the factory lives in a module declared in `MODULES`
 *    (or, until its move, is listed in `LEGACY_ROOT` with the module it goes to).
 *  - Code outside a module imports it only through its `index`.
 *  - A module imports only the factory modules its entry lists; a type-only
 *    import counts. The table has no cycle besides the declared `EXCEPTIONS`.
 *  - A module imports the server's database layer and other services only as
 *    its entry allows.
 *
 * Tests (`__tests__`) are exempt. They exercise internals directly.
 *
 *   bun scripts/fitness/check-factory-modules.ts [--self-test] [--report]
 *
 * `--report` also lists what the files still in `LEGACY_ROOT` would violate
 * once moved (the imports to cut first); it never fails on them.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

import { walkSources } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SERVER_SRC = 'packages/server/src';
const FACTORY_DIR = `${SERVER_SRC}/services/factory`;

const IMPORT_RE = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;

export interface ModuleRule {
  /** The factory modules this one may import. */
  imports: string[];
  /** Whether any file of the module may import the database layer. */
  db: boolean;
  /** With `db: false`, the paths inside the module that still may (its store adapter). */
  dbOnly?: string[];
  /** The server services (first path segment under `services/`) this module may import. */
  services: string[];
}

/** A module table: each module's name and what it may import. */
export interface ModuleTable {
  [module: string]: ModuleRule;
}

/** Files not moved yet: a root file or folder (trailing `/`) and the module it goes to. */
export interface LegacyFiles {
  [entry: string]: string;
}

/** The factory's modules and what each may import. Leaves first. */
export const MODULES: ModuleTable = {
  'test-guard': { imports: [], db: false, services: [] },
  github: {
    imports: [],
    db: false,
    services: ['activities', 'github-app', 'runner-thread-launcher', 'thread-sandboxes'],
  },
  runs: { imports: [], db: true, services: ['browser-events'] },
  'runner-jobs': {
    imports: [],
    db: false,
    services: ['runner-access', 'runner-thread-launcher'],
  },
  flow: { imports: ['github'], db: false, services: [] },
  'flow-setup': {
    imports: ['flow', 'runner-jobs'],
    db: true,
    services: [
      'activities',
      'browser-events',
      'runner-thread-launcher',
      'thread-runner-requests',
      'thread-workspace-cleanup',
    ],
  },
  landing: { imports: ['github'], db: false, dbOnly: ['store/'], services: [] },
  proof: { imports: ['github', 'runner-jobs'], db: false, services: [] },
  lanes: { imports: ['github', 'runner-jobs'], db: true, services: ['activities'] },
  settings: {
    imports: ['github', 'runs', 'lanes', 'flow'],
    db: true,
    services: ['activities', 'project-access', 'schedules'],
  },
  roles: {
    imports: [
      'test-guard',
      'github',
      'runs',
      'runner-jobs',
      'flow',
      'flow-setup',
      'landing',
      'proof',
      'lanes',
      'settings',
      'engine',
    ],
    db: true,
    services: ['*'],
  },
  engine: {
    imports: [
      'test-guard',
      'github',
      'runs',
      'runner-jobs',
      'flow',
      'flow-setup',
      'landing',
      'proof',
      'lanes',
      'settings',
      'roles',
    ],
    db: true,
    services: ['*'],
  },
};

/** Module pairs allowed to import each other, with the reason. Adding one is a design decision. */
export const EXCEPTIONS: Array<{ between: [string, string]; reason: string }> = [
  {
    between: ['roles', 'engine'],
    reason:
      'a role starts and waits for threads through the engine, which runs the roles (design D6)',
  },
];

/**
 * Files not moved yet, with the module each goes to (a trailing `/` names a
 * folder). This list only shrinks; it is removed when the last file moves.
 */
export const LEGACY_ROOT: LegacyFiles = {
  'factory-test-weakening.ts': 'test-guard',
  'factory-risk.ts': 'test-guard',

  'factory-github.ts': 'github',
  'factory-github-retry.ts': 'github',
  'factory-pull-requests.ts': 'github',
  'factory-repo-reads.ts': 'github',
  'factory-branch-reads.ts': 'github',
  'factory-issue-text.ts': 'github',
  'factory-blocked-ci.ts': 'github',
  'factory-ci-actions.ts': 'github',

  'factory-runs.ts': 'runs',
  'factory-runs-model.ts': 'runs',
  'factory-runs-reads.ts': 'runs',
  'factory-runs-writes.ts': 'runs',
  'factory-runs-queue.ts': 'runs',
  'factory-runs-parked.ts': 'runs',
  'factory-runs-spec.ts': 'runs',
  'factory-runs-approvals.ts': 'runs',
  'factory-step-timings.ts': 'runs',
  'factory-thread-stage.ts': 'runs',

  'factory-runner-jobs.ts': 'runner-jobs',
  'factory-step-runner.ts': 'runner-jobs',

  'factory-flow.ts': 'flow',
  'factory-flow-validation.ts': 'flow',
  'factory-step-options.ts': 'flow',

  'factory-flow-setup.ts': 'flow-setup',
  'factory-flow-setup-confirm.ts': 'flow-setup',
  'factory-flow-setup-helpers.ts': 'flow-setup',
  'factory-flow-setup-runner.ts': 'flow-setup',
  'factory-flow-setup-schemas.ts': 'flow-setup',
  'factory-flow-setup-start.ts': 'flow-setup',
  'factory-flow-setup-types.ts': 'flow-setup',
  'factory-flow-setup-verification.ts': 'flow-setup',

  'factory-merge-queue.ts': 'landing',
  'factory-batch-leader.ts': 'landing',
  'factory-batch-leader-steps.ts': 'landing',
  'factory-batches.ts': 'landing',
  'factory-merge-lane.ts': 'landing',

  'factory-proof-runner.ts': 'proof',

  'factory-lanes.ts': 'lanes',
  'factory-lane-sync.ts': 'lanes',
  'factory-lane-conflicts.ts': 'lanes',
  'factory-lane-finish.ts': 'lanes',

  'factory-settings.ts': 'settings',
  'factory-readiness.ts': 'settings',
  'factory-triggers.ts': 'settings',

  'factory-triage.ts': 'roles',
  'factory-review.ts': 'roles',
  'factory-sentinel.ts': 'roles',
  'factory-spec.ts': 'roles',
  'factory-spec-control.ts': 'roles',
  'factory-spec-host.ts': 'roles',
  'factory-role-results.ts': 'roles',
  'factory-incidents.ts': 'roles',

  'factory-action-provider.ts': 'engine',
  'factory-action-provider/': 'engine',
  'factory-agent-tools.ts': 'engine',
  'factory-approval-carry.ts': 'engine',
  'factory-approval-requests.ts': 'engine',
  'factory-dependencies.ts': 'engine',
  'factory-early-integration.ts': 'engine',
  'factory-early-watch.ts': 'engine',
  'factory-flow-runs.ts': 'engine',
  'factory-flow-runs-provider.ts': 'engine',
  'factory-flow-runs-settle.ts': 'engine',
  'factory-flow-runs-split.ts': 'engine',
  'factory-flow-runs-support.ts': 'engine',
  'factory-flow-setup-live.ts': 'engine',
  'factory-follow-ups.ts': 'engine',
  'factory-integrate.ts': 'engine',
  'factory-merge-batch.ts': 'engine',
  'factory-parent-close.ts': 'engine',
  'factory-queue.ts': 'engine',
  'factory-queue-flows.ts': 'engine',
  'factory-queue-port.ts': 'engine',
  'factory-replaced-pr.ts': 'engine',
  'factory-retry-resume.ts': 'engine',
  'factory-run-control.ts': 'engine',
  'factory-sandbox-launch.ts': 'engine',
  'factory-stacking.ts': 'engine',
  'factory-superseded.ts': 'engine',
  'factory-thread-requests.ts': 'engine',
  'factory-thread-waits.ts': 'engine',
  'factory-watcher.ts': 'engine',
  'factory-watcher-admission.ts': 'engine',
  'factory-watcher-parked.ts': 'engine',
  'factory-watcher-state.ts': 'engine',
};

/** Where a file of the server sits, as far as the factory's rules care. */
export type Place =
  /** A file inside a declared module folder; `file` is its path inside the module. */
  | { kind: 'module'; module: string; file: string }
  /** A file still at the factory's root (or in a legacy folder), with the module it goes to. */
  | { kind: 'legacy'; module: string; name: string }
  /** A factory file that is in no module and not listed. */
  | { kind: 'unplaced'; name: string }
  /** The database layer, a server service, or anything else. */
  | { kind: 'db' }
  | { kind: 'service'; service: string }
  | { kind: 'other' };

const stripExt = (path: string) => path.replace(/\.(js|ts|tsx)$/, '');

/** The place of a repository-relative path (extension optional). */
export function placeOf(
  path: string,
  modules: ModuleTable = MODULES,
  legacy: LegacyFiles = LEGACY_ROOT,
): Place {
  const bare = stripExt(path);
  if (bare === FACTORY_DIR || bare.startsWith(`${FACTORY_DIR}/`)) {
    const [head, ...rest] = bare.slice(FACTORY_DIR.length + 1).split('/');
    if (rest.length === 0) {
      const planned = legacy[`${head}.ts`];
      return planned
        ? { kind: 'legacy', module: planned, name: `${head}.ts` }
        : { kind: 'unplaced', name: `${head}.ts` };
    }
    if (modules[head]) return { kind: 'module', module: head, file: rest.join('/') };
    const planned = legacy[`${head}/`];
    return planned
      ? { kind: 'legacy', module: planned, name: `${head}/` }
      : { kind: 'unplaced', name: `${head}/` };
  }
  if (bare.startsWith(`${SERVER_SRC}/db/`) || bare === `${SERVER_SRC}/db`) return { kind: 'db' };
  if (bare.startsWith(`${SERVER_SRC}/services/`)) {
    return { kind: 'service', service: bare.slice(`${SERVER_SRC}/services/`.length).split('/')[0] };
  }
  return { kind: 'other' };
}

/** What an import specifier in `file` points at. */
export function targetOf(
  file: string,
  spec: string,
  modules: ModuleTable = MODULES,
  legacy: LegacyFiles = LEGACY_ROOT,
): Place {
  if (spec === 'drizzle-orm' || spec.startsWith('drizzle-orm/')) return { kind: 'db' };
  if (!spec.startsWith('.')) return { kind: 'other' };
  return placeOf(posix.normalize(posix.join(posix.dirname(file), spec)), modules, legacy);
}

const excepted = (a: string, b: string) =>
  EXCEPTIONS.some(({ between: [x, y] }) => (x === a && y === b) || (x === b && y === a));

function dbAllowed(rule: ModuleRule, fileInModule: string): boolean {
  return rule.db || (rule.dbOnly ?? []).some((prefix) => fileInModule.startsWith(prefix));
}

/**
 * Why `from` may not import `to`, or null. `from.kind === 'legacy'` is judged
 * as the module it goes to, which is what `--report` lists.
 */
export function classify(from: Place, to: Place, modules: ModuleTable = MODULES): string | null {
  const fromModule = from.kind === 'module' || from.kind === 'legacy' ? from.module : null;

  if (to.kind === 'module' && fromModule !== to.module && to.file !== 'index') {
    return `import ${to.module} through its index, not ${to.file}`;
  }
  if (fromModule === null) return null;
  const rule = modules[fromModule];
  if (!rule) return null;

  if (to.kind === 'module' || to.kind === 'legacy') {
    if (to.module === fromModule) return null;
    if (rule.imports.includes(to.module)) return null;
    return `${fromModule} must not import ${to.module}`;
  }
  if (to.kind === 'db') {
    const file = from.kind === 'module' ? from.file : '';
    return dbAllowed(rule, file) ? null : `${fromModule} must not import the database layer`;
  }
  if (to.kind === 'service') {
    if (rule.services.includes('*') || rule.services.includes(to.service)) return null;
    return `${fromModule} must not import services/${to.service}`;
  }
  return null;
}

/** A cycle in the table that `EXCEPTIONS` does not cover, as the modules on it, or null. */
export function findCycle(modules: ModuleTable = MODULES): string[] | null {
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (name: string): string[] | null => {
    const at = path.indexOf(name);
    if (at !== -1) return [...path.slice(at), name];
    if (done.has(name)) return null;
    path.push(name);
    for (const next of modules[name]?.imports ?? []) {
      if (excepted(name, next)) continue;
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    done.add(name);
    return null;
  };
  for (const name of Object.keys(modules)) {
    const cycle = visit(name);
    if (cycle) return cycle;
  }
  return null;
}

/** Problems of the table itself: an unknown module on a row, or a cycle. */
export function tableProblems(modules: ModuleTable = MODULES): string[] {
  const problems: string[] = [];
  for (const [name, rule] of Object.entries(modules)) {
    for (const dep of rule.imports) {
      if (!modules[dep]) problems.push(`${name} lists the unknown module ${dep}`);
      else if (modules[dep].imports.includes(name) && !excepted(name, dep) && name < dep) {
        problems.push(`${name} and ${dep} import each other without a declared exception`);
      }
    }
  }
  const cycle = findCycle(modules);
  if (cycle) problems.push(`the table has a cycle: ${cycle.join(' → ')}`);
  return problems;
}

function importsOf(source: string): Array<{ spec: string; line: number }> {
  const found: Array<{ spec: string; line: number }> = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    found.push({ spec: m[1], line: source.slice(0, m.index).split('\n').length });
  }
  return found;
}

function runSelfTest(): void {
  const modules: ModuleTable = {
    leaf: { imports: [], db: false, services: [] },
    queue: { imports: ['leaf'], db: false, dbOnly: ['store/'], services: ['activities'] },
    hub: { imports: ['leaf', 'queue'], db: true, services: ['*'] },
  };
  const legacy = { 'factory-old.ts': 'hub', 'factory-leafish.ts': 'leaf' };
  const at = (file: string) => placeOf(`${FACTORY_DIR}/${file}`, modules, legacy);
  const to = (file: string, spec: string) =>
    targetOf(`${FACTORY_DIR}/${file}`, spec, modules, legacy);

  const allowed: Array<[string, string]> = [
    ['leaf/a.ts', './b.js'],
    ['queue/a.ts', '../leaf/index.js'],
    ['queue/store/drizzle.ts', '../../../../db/index.js'],
    ['queue/store/drizzle.ts', 'drizzle-orm'],
    ['queue/a.ts', '../../activities/server-activities.js'],
    ['queue/a.ts', '../../../lib/logger.js'],
    ['hub/a.ts', '../queue/index.js'],
    ['hub/a.ts', '../factory-old.js'],
    ['hub/a.ts', '../../runner-manager.js'],
    ['factory-old.ts', './queue/index.js'],
  ];
  const forbidden: Array<[string, string]> = [
    ['queue/a.ts', '../leaf/a.js'],
    ['leaf/a.ts', '../queue/index.js'],
    ['leaf/a.ts', '../factory-old.js'],
    ['queue/a.ts', '../hub/index.js'],
    ['queue/a.ts', '../../../db/index.js'],
    ['queue/a.ts', 'drizzle-orm'],
    ['leaf/a.ts', '../../activities/server-activities.js'],
    ['queue/a.ts', '../../runner-manager.js'],
    ['factory-old.ts', './queue/a.js'],
  ];
  for (const [file, spec] of allowed) {
    const reason = classify(at(file), to(file, spec), modules);
    if (reason) {
      throw new Error(`self-test rejected allowed ${file} → ${spec}: ${reason}`);
    }
  }
  for (const [file, spec] of forbidden) {
    if (!classify(at(file), to(file, spec), modules)) {
      throw new Error(`self-test accepted forbidden ${file} → ${spec}`);
    }
  }
  const outside = placeOf(`${SERVER_SRC}/trpc/ports/factory.ts`, modules, legacy);
  const inner = targetOf(
    `${SERVER_SRC}/trpc/ports/factory.ts`,
    '../../services/factory/queue/a.js',
    modules,
    legacy,
  );
  if (!classify(outside, inner, modules)) {
    throw new Error('self-test accepted an internal import from outside the factory');
  }
  if (at('factory-new.ts').kind !== 'unplaced' || at('reports/a.ts').kind !== 'unplaced') {
    throw new Error('self-test placed an undeclared file or folder');
  }
  const cyclic = { ...modules, leaf: { imports: ['hub'], db: false, services: [] } };
  if (!findCycle(cyclic)) throw new Error('self-test missed a cycle in the table');
  if (findCycle(modules)) throw new Error('self-test found a cycle in an acyclic table');
  console.log('factory-modules self-test ok — allowed and forbidden fixtures classified correctly');
}

/** Every file and folder directly under the factory that holds sources. */
function rootEntries(): string[] {
  const abs = join(ROOT, FACTORY_DIR);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((entry) => entry !== '__tests__')
    .map((entry) => (statSync(join(abs, entry)).isDirectory() ? `${entry}/` : entry))
    .filter((entry) => entry.endsWith('/') || /\.(ts|tsx)$/.test(entry));
}

if (import.meta.main) {
  if (process.argv.includes('--self-test')) runSelfTest();
  const report = process.argv.includes('--report');

  const violations: string[] = tableProblems().map((p) => `[table] ${p}`);
  const pending: string[] = [];

  const present = new Set(rootEntries());
  for (const entry of present) {
    const name = entry.endsWith('/') ? entry.slice(0, -1) : entry;
    if (entry.endsWith('/') ? MODULES[name] || LEGACY_ROOT[entry] : LEGACY_ROOT[entry]) continue;
    violations.push(
      entry.endsWith('/')
        ? `[undeclared module] ${FACTORY_DIR}/${entry}  add it to MODULES`
        : `[file outside a module] ${FACTORY_DIR}/${entry}  put it in a module folder`,
    );
  }
  for (const entry of Object.keys(LEGACY_ROOT)) {
    if (!present.has(entry)) {
      violations.push(`[stale LEGACY_ROOT entry] ${entry}  it moved; remove the entry`);
    }
  }
  for (const name of Object.keys(MODULES)) {
    const dir = join(ROOT, FACTORY_DIR, name);
    if (existsSync(dir) && !existsSync(join(dir, 'index.ts'))) {
      violations.push(`[module without an entry] ${FACTORY_DIR}/${name}/  add index.ts`);
    }
  }

  for (const file of walkSources(join(ROOT, SERVER_SRC))) {
    const rel = relative(ROOT, file).split('\\').join('/');
    const from = placeOf(rel);
    for (const { spec, line } of importsOf(readFileSync(file, 'utf8'))) {
      const to = targetOf(rel, spec);
      const reason = classify(from, to);
      if (!reason) continue;
      const entry = `[${reason}] ${rel}:${line}  ${spec}`;
      // A file not moved yet is held to the entry rule only; the rest is its
      // module's list of imports to cut before the move.
      if (from.kind === 'legacy' && !reason.startsWith('import ')) pending.push(entry);
      else violations.push(entry);
    }
  }

  if (report && pending.length > 0) {
    console.log(`Imports to cut before their file moves (${pending.length}):\n`);
    for (const p of pending.sort()) console.log('  ' + p);
    console.log('');
  }
  if (violations.length > 0) {
    console.error('Factory module violations:\n');
    for (const v of violations) console.error('  ' + v);
    console.error(`\n${violations.length} violation(s)`);
    process.exit(1);
  }
  const left = Object.keys(LEGACY_ROOT).length;
  console.log(
    `factory modules ok — ${EXCEPTIONS.length} declared exception(s), ${left} file(s) not moved yet`,
  );
}
