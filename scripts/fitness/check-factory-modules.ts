#!/usr/bin/env bun
/**
 * Fitness function: the issue factory's modules
 * (`packages/server/src/services/factory/<module>/`, openspec
 * `factory-module-boundaries`).
 *
 * Rules:
 *  - Every source file of the factory lives in a module declared in `MODULES`.
 *  - Code outside a module imports it only through its `index` (the two
 *    modules of a declared exception import each other's files directly).
 *  - A module imports only the factory modules its entry lists; a type-only
 *    import counts. The table has no cycle besides the declared `EXCEPTIONS`.
 *  - A module imports the server's database layer and other services only as
 *    its entry allows.
 *  - Only the host's adapter (`github`) knows the host (openspec
 *    `factory-host-ports`): no other module imports `@funny/core/github-app`
 *    (a type-only import counts) or names a `Github…` identifier. No exception.
 *
 * Tests (`__tests__`) are exempt. They exercise internals directly.
 *
 *   bun scripts/fitness/check-factory-modules.ts
 *
 * Its rules are tested in `check-factory-modules.test.ts`, which
 * `fitness:factory-modules` runs first.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

import { importsOf } from './imports-of';
import { stripComments, walkSources } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SERVER_SRC = 'packages/server/src';
const FACTORY_DIR = `${SERVER_SRC}/services/factory`;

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

/** The factory's modules and what each may import. Leaves first. */
export const MODULES: ModuleTable = {
  notices: { imports: [], db: false, services: [] },
  host: { imports: [], db: false, services: [] },
  'test-guard': { imports: ['host'], db: false, services: [] },
  definition: { imports: [], db: false, services: [] },
  github: {
    imports: ['host'],
    db: false,
    services: ['activities', 'github-app', 'runner-thread-launcher', 'thread-sandboxes'],
  },
  runs: { imports: ['notices'], db: true, services: ['browser-events'] },
  gates: { imports: ['notices'], db: true, services: [] },
  intake: { imports: [], db: true, services: [] },
  benchmarks: { imports: [], db: true, services: [] },
  scorers: { imports: ['runs', 'role-runner'], db: true, services: [] },
  outcomes: { imports: ['runs', 'scorers', 'durability'], db: true, services: [] },
  durability: { imports: ['host'], db: true, services: [] },
  'runner-jobs': {
    imports: [],
    db: false,
    // A job in a sandbox wakes its machine first, and says the machine is in use.
    services: ['runner-request', 'runner-thread-launcher', 'thread-sandboxes'],
  },
  flow: { imports: ['host', 'definition'], db: false, services: [] },
  'flow-setup': {
    imports: ['host', 'flow', 'runner-jobs'],
    db: true,
    services: [
      'activities',
      'browser-events',
      'runner-thread-launcher',
      'thread-runner-requests',
      'thread-workspace-cleanup',
    ],
  },
  landing: { imports: ['host'], db: false, dbOnly: ['store/'], services: [] },
  proof: { imports: ['host', 'runner-jobs'], db: false, services: [] },
  lanes: { imports: ['host', 'runner-jobs'], db: true, services: ['activities'] },
  settings: {
    imports: ['host', 'runs', 'lanes', 'flow', 'definition'],
    db: true,
    services: ['activities', 'project-access', 'schedules'],
  },
  'role-runner': { imports: [], db: false, services: [] },
  roles: {
    imports: [
      'test-guard',
      'role-runner',
      'host',
      'runs',
      'runner-jobs',
      'flow',
      'flow-setup',
      'landing',
      'proof',
      'lanes',
      'settings',
    ],
    db: true,
    services: ['*'],
  },
  admission: { imports: ['host', 'runs', 'roles', 'settings'], db: false, services: [] },
  engine: {
    imports: [
      'test-guard',
      'admission',
      'role-runner',
      'host',
      'github',
      'notices',
      'runs',
      'gates',
      'runner-jobs',
      'flow',
      'flow-setup',
      'landing',
      'proof',
      'lanes',
      'settings',
      'roles',
      'durability',
      'scorers',
    ],
    db: true,
    services: ['*'],
  },
};

/** Module pairs allowed to import each other, with the reason. Adding one is a design decision. */
export const EXCEPTIONS: Array<{ between: [string, string]; reason: string }> = [];

/** Where a file of the server sits, as far as the factory's rules care. */
export type Place =
  /** A file inside a declared module folder; `file` is its path inside the module. */
  | { kind: 'module'; module: string; file: string }
  /** A factory file that is in no declared module. */
  | { kind: 'unplaced'; name: string }
  /** The database layer, a server service, or anything else. */
  | { kind: 'db' }
  | { kind: 'service'; service: string }
  | { kind: 'other' };

const stripExt = (path: string) => path.replace(/\.(js|ts|tsx)$/, '');

/** The place of a repository-relative path (extension optional). */
export function placeOf(path: string, modules: ModuleTable = MODULES): Place {
  const bare = stripExt(path);
  if (bare === FACTORY_DIR || bare.startsWith(`${FACTORY_DIR}/`)) {
    const [head, ...rest] = bare.slice(FACTORY_DIR.length + 1).split('/');
    if (rest.length === 0) return { kind: 'unplaced', name: `${head}.ts` };
    return modules[head]
      ? { kind: 'module', module: head, file: rest.join('/') }
      : { kind: 'unplaced', name: `${head}/` };
  }
  if (bare.startsWith(`${SERVER_SRC}/db/`) || bare === `${SERVER_SRC}/db`) return { kind: 'db' };
  if (bare.startsWith(`${SERVER_SRC}/services/`)) {
    return { kind: 'service', service: bare.slice(`${SERVER_SRC}/services/`.length).split('/')[0] };
  }
  return { kind: 'other' };
}

/** What an import specifier in `file` points at. */
export function targetOf(file: string, spec: string, modules: ModuleTable = MODULES): Place {
  if (spec === 'drizzle-orm' || spec.startsWith('drizzle-orm/')) return { kind: 'db' };
  if (!spec.startsWith('.')) return { kind: 'other' };
  return placeOf(posix.normalize(posix.join(posix.dirname(file), spec)), modules);
}

const excepted = (a: string, b: string) =>
  EXCEPTIONS.some(({ between: [x, y] }) => (x === a && y === b) || (x === b && y === a));

function dbAllowed(rule: ModuleRule, fileInModule: string): boolean {
  return rule.db || (rule.dbOnly ?? []).some((prefix) => fileInModule.startsWith(prefix));
}

/** Why code outside `to`'s module may not import that file, or null. */
function entryReason(fromModule: string | null, to: Place): string | null {
  if (to.kind !== 'module' || to.file === 'index' || fromModule === to.module) return null;
  // Two modules of a declared exception import each other's files directly:
  // an index on a cycle would load both modules whole to resolve one name.
  if (fromModule !== null && excepted(fromModule, to.module)) return null;
  return `import ${to.module} through its index, not ${to.file}`;
}

/** Why a file of `module` (at `file` inside it) may not import `to` under `rule`, or null. */
function tableReason(module: string, file: string, rule: ModuleRule, to: Place): string | null {
  if (to.kind === 'module') {
    const allowed = to.module === module || rule.imports.includes(to.module);
    return allowed ? null : `${module} must not import ${to.module}`;
  }
  if (to.kind === 'db') {
    return dbAllowed(rule, file) ? null : `${module} must not import the database layer`;
  }
  if (to.kind === 'service') {
    const allowed = rule.services.includes('*') || rule.services.includes(to.service);
    return allowed ? null : `${module} must not import services/${to.service}`;
  }
  return null;
}

/** Why `from` may not import `to`, or null. */
export function classify(from: Place, to: Place, modules: ModuleTable = MODULES): string | null {
  const fromModule = from.kind === 'module' ? from.module : null;
  const entry = entryReason(fromModule, to);
  if (entry || from.kind !== 'module') return entry;
  const rule = modules[from.module];
  return rule ? tableReason(from.module, from.file, rule, to) : null;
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

/** Every file and folder directly under the factory that holds sources. */
function rootEntries(): string[] {
  const abs = join(ROOT, FACTORY_DIR);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((entry) => entry !== '__tests__')
    .map((entry) => (statSync(join(abs, entry)).isDirectory() ? `${entry}/` : entry))
    .filter((entry) => entry.endsWith('/') || /\.(ts|tsx)$/.test(entry));
}

/** The module that adapts the factory's host: the only one that may know it. */
const HOST_ADAPTER = 'github';
/** The host's client package. */
const HOST_CLIENT = '@funny/core/github-app';
const HOST_NAME = /\bGithub[A-Z]\w*/g;
const TEST_FILE = /\.test$/;

/** String and template literals blanked out, line count kept: what is left is code. */
const stripStrings = (source: string) =>
  source.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (text) =>
    text.replace(/[^\n]/g, ' '),
  );

/**
 * Where a factory file outside the host's adapter knows the host: an import
 * of the host's client package, or an identifier named after the host. Test
 * files are exempt, as they are for the module rules.
 */
export function hostLeaks(
  from: Place,
  source: string,
): Array<{ reason: string; line: number; text: string }> {
  if (from.kind !== 'module' || from.module === HOST_ADAPTER || TEST_FILE.test(from.file)) {
    return [];
  }
  const leaks: Array<{ reason: string; line: number; text: string }> = [];
  for (const { spec, line } of importsOf(source)) {
    if (spec === HOST_CLIENT || spec.startsWith(`${HOST_CLIENT}/`)) {
      leaks.push({
        reason: `${from.module} must not import ${HOST_CLIENT}: use the host module's types`,
        line,
        text: spec,
      });
    }
  }
  const code = stripStrings(stripComments(source));
  for (const match of code.matchAll(HOST_NAME)) {
    leaks.push({
      reason: `${from.module} must not name a host-specific identifier`,
      line: code.slice(0, match.index).split('\n').length,
      text: match[0],
    });
  }
  return leaks;
}

if (import.meta.main) {
  const violations: string[] = tableProblems().map((p) => `[table] ${p}`);

  for (const entry of rootEntries()) {
    if (entry.endsWith('/') && MODULES[entry.slice(0, -1)]) continue;
    violations.push(
      entry.endsWith('/')
        ? `[undeclared module] ${FACTORY_DIR}/${entry}  add it to MODULES`
        : `[file outside a module] ${FACTORY_DIR}/${entry}  put it in a module folder`,
    );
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
    const source = readFileSync(file, 'utf8');
    for (const leak of hostLeaks(from, source)) {
      violations.push(`[${leak.reason}] ${rel}:${leak.line}  ${leak.text}`);
    }
    for (const { spec, line } of importsOf(source)) {
      const to = targetOf(rel, spec);
      const reason = classify(from, to);
      if (!reason) continue;
      violations.push(`[${reason}] ${rel}:${line}  ${spec}`);
    }
  }

  if (violations.length > 0) {
    console.error('Factory module violations:\n');
    for (const v of violations) console.error('  ' + v);
    console.error(`\n${violations.length} violation(s)`);
    process.exit(1);
  }
  console.log(
    `factory modules ok — ${Object.keys(MODULES).length} modules, ${EXCEPTIONS.length} declared exception(s)`,
  );
}
