// The check of `.funny/automations/architecture-drift.yaml`: what the architecture rules
// of `bun run lint` and the hooks do not stop, one line of JSON each.
//
//   bun scripts/architecture-drift.ts
//
// Three kinds of finding:
//   check-not-run:<script>   a check of scripts/fitness that no hook, workflow or `lint` runs
//   import-cycle:<file>      files that import each other in a circle, types included
//   package-cycle:<package>  the same between packages
//
// The hooks stop a circle of code that runs; one closed by `import type` passes, and it
// still means that none of its files can be read, moved or tested without the others.
// Fails when it finds no file or no check.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { git } from './lib/git-history';

/** Two files that share a type are one module in two files: not worth an issue. */
const MIN_CYCLE = 3;
const MAX_FILES = 25;

const NOT_SOURCE = /\/(?:__tests__|generated|vendor)\/|\.d\.ts$|\.(?:test|spec|stories)\.tsx?$/;
const IMPORT =
  /^\s*(?:import|export)\b([^'"`;]*?)\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/gm;

export interface Import {
  to: string;
  isType: boolean;
}

/** What a file imports, as it is written. An `import()` inside a type counts as one that runs. */
export const importsIn = (text: string): Import[] =>
  [...text.matchAll(IMPORT)].map(([, names = '', from, bare, dynamic]) => ({
    to: from ?? bare ?? dynamic ?? '',
    isType: /^\s*type\b/.test(names),
  }));

export type Graph = ReadonlyMap<string, readonly Import[]>;

const targets = (graph: Graph, from: string) =>
  (graph.get(from) ?? []).filter(({ to }) => graph.has(to));

/** The nodes that can reach each other, in groups of `min` or more. (Tarjan's algorithm.) */
export function cyclesIn(graph: Graph, min: number): string[][] {
  const order = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  const visit = (node: string): number => {
    const at = order.size;
    order.set(node, at);
    stack.push(node);
    onStack.add(node);
    let low = at;
    for (const { to } of targets(graph, node)) {
      if (!order.has(to)) low = Math.min(low, visit(to));
      else if (onStack.has(to)) low = Math.min(low, order.get(to) ?? low);
    }
    if (low === at) {
      const group = stack.splice(stack.indexOf(node));
      for (const member of group) onStack.delete(member);
      if (group.length >= min) cycles.push(group.sort());
    }
    return low;
  };
  for (const node of graph.keys()) if (!order.has(node)) visit(node);
  return cycles.sort((a, b) => b.length - a.length || (a[0] ?? '').localeCompare(b[0] ?? ''));
}

type Steps = ReadonlyMap<string, { node: string; isType: boolean }>;

/** For each node that can be reached from `start`, the first step into it, the nearest first. */
function stepsFrom(graph: Graph, start: string): Steps {
  const steps = new Map<string, { node: string; isType: boolean }>();
  const queue = [start];
  for (const node of queue) {
    for (const { to, isType } of targets(graph, node)) {
      if (steps.has(to)) continue;
      steps.set(to, { node, isType });
      if (to !== start) queue.push(to);
    }
  }
  return steps;
}

/** The shortest way from a node back to itself, with `(type)` after a file only a type needs. */
export function shortestLoop(graph: Graph, start: string): string[] {
  const steps = stepsFrom(graph, start);
  const loop: string[] = [];
  let at = start;
  for (let step = steps.get(at); step; step = at === start ? undefined : steps.get(at)) {
    loop.unshift(step.isType ? `${at} (type)` : at);
    at = step.node;
  }
  return loop.length > 0 ? [start, ...loop] : [];
}

/** The findings for the circles of a graph, the largest first. */
export const cycleFindings = (kind: 'import' | 'package', graph: Graph, min: number): string[] =>
  cyclesIn(graph, min).map((group) =>
    JSON.stringify({
      // Its first file names it: a circle that gains a file is still the same one.
      id: `${kind}-cycle:${group[0]}`,
      size: group.length,
      shortestLoop: shortestLoop(graph, group[0] ?? ''),
      members: group.slice(0, MAX_FILES),
    }),
  );

/** Every script that `text` starts, directly or through another one. */
function scriptsRun(text: string, scripts: Readonly<Record<string, string>>): Set<string> {
  const run = new Set<string>();
  const texts = [text];
  for (const current of texts) {
    for (const [, name = ''] of current.matchAll(/\bbun run ([\w:-]+)/g)) {
      const command = scripts[name];
      if (run.has(name) || !command) continue;
      run.add(name);
      texts.push(command);
    }
  }
  return run;
}

/** The checks that exist and that nothing runs. `text`: the hooks and the workflows. */
export function checkFindings(
  checks: readonly string[],
  scripts: Readonly<Record<string, string>>,
  text: string,
): string[] {
  const active = text.replace(/^\s*#.*$/gm, '');
  const commands = [active, ...[...scriptsRun(active, scripts)].map((name) => scripts[name])].join(
    '\n',
  );
  return checks.flatMap((file) => {
    if (commands.includes(file)) return [];
    const script = Object.keys(scripts).find((name) => scripts[name]?.includes(file));
    return JSON.stringify({ id: `check-not-run:${file}`, script: script ?? null });
  });
}

interface Graphs {
  files: Graph;
  packages: Graph;
}

function readGraphs(): Graphs {
  const sources = git('ls-files', '--', 'packages/*/src/*')
    .split('\n')
    .filter((file) => /\.tsx?$/.test(file) && !NOT_SOURCE.test(file));
  const known = new Set(sources);
  const folderOf = (file: string) => file.split('/').slice(0, 2).join('/');
  const packageNames = new Map<string, string>();
  for (const folder of new Set(sources.map(folderOf))) {
    const manifest = join(folder, 'package.json');
    if (!existsSync(manifest)) continue;
    const { name }: { name: string } = JSON.parse(readFileSync(manifest, 'utf8'));
    packageNames.set(name, folder);
  }
  const fileOf = (from: string, to: string) => {
    if (!to.startsWith('.') && !to.startsWith('@/')) return undefined;
    const path = to.startsWith('.')
      ? join(dirname(from), to)
      : join(folderOf(from), 'src', to.slice(2));
    const base = path.replace(/\.jsx?$/, '');
    return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(
      (candidate) => known.has(candidate),
    );
  };
  const files = new Map<string, Import[]>();
  const packages = new Map<string, Import[]>(
    [...packageNames.values()].map((folder) => [folder, []]),
  );
  for (const file of sources) {
    const imports = importsIn(readFileSync(file, 'utf8'));
    files.set(
      file,
      imports.flatMap(({ to, isType }) => {
        const target = fileOf(file, to);
        return target ? { to: target, isType } : [];
      }),
    );
    for (const { to, isType } of imports) {
      const name = to.split('/').slice(0, to.startsWith('@') ? 2 : 1);
      const target = packageNames.get(name.join('/'));
      if (target && target !== folderOf(file))
        packages.get(folderOf(file))?.push({ to: target, isType });
    }
  }
  return { files, packages };
}

if (import.meta.main) {
  const checks = git('ls-files', '--', 'scripts/fitness/check-*.ts')
    .split('\n')
    .filter((file) => file && !file.endsWith('.test.ts'));
  const { files, packages } = readGraphs();
  if (checks.length === 0 || files.size === 0) throw new Error('no check or no source was found');
  const { scripts }: { scripts: Record<string, string> } = JSON.parse(
    readFileSync('package.json', 'utf8'),
  );
  const runners = git(
    'ls-files',
    '--',
    'lefthook.yml',
    '.github',
    'scripts/git-hooks',
    'scripts/pre-push.ts',
  )
    .split('\n')
    .filter(Boolean)
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  for (const finding of [
    ...checkFindings(checks, scripts, runners),
    ...cycleFindings('package', packages, 2),
    ...cycleFindings('import', files, MIN_CYCLE),
  ]) {
    console.log(finding);
  }
}
