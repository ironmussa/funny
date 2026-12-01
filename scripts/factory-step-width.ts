#!/usr/bin/env bun
/**
 * Measures how wide the issue factory's step inputs are (openspec
 * `factory-step-capabilities`, design D9): the dependency bags, the step
 * capabilities, the links between step modules, what each step module can
 * reach and what it reads, and the glue that builds the provider's input.
 *
 *   bun scripts/factory-step-width.ts
 *
 * A report, not a check: it never fails. The repository's `typescript` (7.x)
 * has no JS API, so declarations are read with a brace-depth scan of the
 * source, comments stripped.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const FACTORY = join(ROOT, 'packages/server/src/services/factory');
const ENGINE = join(FACTORY, 'engine');
const PROVIDER_DIR = join(ENGINE, 'factory-action-provider');
const CAPS_DIR = join(ENGINE, 'factory-step-capabilities');
const BAG = 'FactoryActionProviderDeps';
const CAPABILITY_NAMES = [
  'record',
  'threads',
  'issue',
  'pullRequest',
  'gates',
  'coordination',
] as const;

/** Comments out, string contents kept (a `//` inside a string is not a comment here). */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

interface Width {
  members: string[];
  optional: number;
  callbacks: number;
}

/** How a character changes the nesting depth (`=>` is not a closing angle bracket). */
function depthStep(c: string, previous: string): number {
  if ('{(['.includes(c) || c === '<') return 1;
  if ('})]'.includes(c)) return -1;
  return c === '>' && previous !== '=' ? -1 : 0;
}

/** The lines at the top level of the body that starts at `from`, up to its closing brace. */
function topLevelLines(text: string, from: number): string[] {
  const lines: string[] = [];
  let line = '';
  let depth = 1;
  for (let i = from; i < text.length && depth > 0; i++) {
    const c = text[i];
    depth += depthStep(c, text[i - 1]);
    const ends = depth === 1 && (c === ';' || c === '\n');
    if (ends && line.trim()) lines.push(line.trim());
    if (ends) line = '';
    else if (depth >= 1) line += c;
  }
  return lines;
}

/** Members, optional ones and callbacks among a body's top-level lines. */
function widthOfLines(lines: string[]): Width {
  const members = lines.filter((l) => /^(readonly\s+)?[A-Za-z_$][\w$]*\??\s*[:(<]/.test(l));
  const isCallback = (l: string) =>
    /^[\w$]+\??\s*[(<]/.test(l) || /^[\w$]+\??\s*:\s*(\(|<)[\s\S]*=>/.test(l);
  return {
    members: members.map((l) => l.replace(/^readonly\s+/, '').split(/[?:(<]/)[0]),
    optional: members.filter((l) => /^(readonly\s+)?[\w$]+\?/.test(l)).length,
    callbacks: members.filter(isCallback).length,
  };
}

/** The members of `interface name` / `type name = {`, at their top level. */
function widthOf(source: string, name: string): Width | null {
  const text = stripComments(source);
  const found = new RegExp(
    `(?:^|\\n)\\s*(?:export\\s+)?(?:interface\\s+${name}\\b[^{]*\\{|type\\s+${name}\\s*=\\s*\\{)`,
  ).exec(text);
  return found ? widthOfLines(topLevelLines(text, found.index + found[0].length)) : null;
}

function read(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function filesOf(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(dir, f));
}

/** Where an interface or type is declared, among `files`. */
function findWidth(files: string[], name: string): { file: string; width: Width } | null {
  for (const file of files) {
    const width = widthOf(read(file), name);
    if (width) return { file, width };
  }
  return null;
}

const rel = (path: string) => path.replace(`${FACTORY}/`, '');
const pad = (s: string | number, n: number) => String(s).padEnd(n);

function table(rows: (string | number)[][], header: string[]): void {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => String(r[i]).length)));
  const fmt = (r: (string | number)[]) => `| ${r.map((c, i) => pad(c, widths[i])).join(' | ')} |`;
  console.log(fmt(header));
  console.log(`| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`);
  for (const r of rows) console.log(fmt(r));
  console.log('');
}

const engineFiles = [...filesOf(ENGINE), ...filesOf(PROVIDER_DIR), ...filesOf(CAPS_DIR)];
const providerEntry = join(ENGINE, 'factory-action-provider.ts');

// 1. The bags and, once they exist, the capabilities and the provider's input.
const declared: [string, string][] = [
  ['FactoryWatcherDeps', 'bag'],
  ['FactoryFlowRunsDeps', 'bag'],
  [BAG, 'bag'],
  ['StepCapabilities', 'capabilities'],
  ['FactoryProviderInput', 'provider input'],
  ['RunRecord', 'capability'],
  ['RunThreads', 'capability'],
  ['RunIssue', 'capability'],
  ['RunPullRequest', 'capability'],
  ['RunGates', 'capability'],
  ['RunCoordination', 'capability'],
];
const widths = new Map<string, Width>();
const rows: (string | number)[][] = [];
for (const [name, kind] of declared) {
  const found = findWidth(engineFiles, name);
  if (!found) continue;
  widths.set(name, found.width);
  rows.push([
    name,
    kind,
    rel(found.file),
    found.width.members.length,
    found.width.optional,
    found.width.callbacks,
  ]);
}
console.log('## Interfaces\n');
table(rows, ['Name', 'Kind', 'File', 'Members', 'Optional', 'Callbacks']);

// 2. Links between step modules.
const linkRows: (string | number)[][] = [];
let linkMembers = 0;
for (const file of filesOf(PROVIDER_DIR)) {
  const text = stripComments(read(file));
  for (const m of text.matchAll(/interface\s+(\w+(?:Links|Target))\b/g)) {
    const width = widthOf(text, m[1]);
    if (!width) continue;
    linkMembers += width.members.length;
    linkRows.push([m[1], rel(file), width.members.length, width.members.join(', ')]);
  }
}
console.log(`## Links: ${linkRows.length} interfaces, ${linkMembers} members\n`);
table(linkRows, ['Interface', 'File', 'Members', 'Names']);

// 3. What each step module can reach and what it reads.
const bagWidth = widths.get(BAG)?.members.length ?? 0;
const capabilityWidth = (name: string): number => {
  const type = {
    record: 'RunRecord',
    threads: 'RunThreads',
    issue: 'RunIssue',
    pullRequest: 'RunPullRequest',
    gates: 'RunGates',
    coordination: 'RunCoordination',
  }[name];
  return type ? (widths.get(type)?.members.length ?? 0) : 0;
};
const moduleRows: (string | number)[][] = [];
for (const file of [providerEntry, ...filesOf(PROVIDER_DIR)]) {
  const text = stripComments(read(file));
  const bagReads = new Set([...text.matchAll(/\bdeps\.(\w+)/g)].map((m) => m[1]));
  const capsNamed = new Set<string>();
  for (const m of text.matchAll(/Pick<\s*StepCapabilities\s*,([^>]+)>/g)) {
    for (const n of m[1].matchAll(/'(\w+)'/g)) capsNamed.add(n[1]);
  }
  if (/\bStepCapabilities\b(?!\s*,)/.test(text) && !/Pick<\s*StepCapabilities/.test(text)) {
    for (const name of CAPABILITY_NAMES) if (text.includes(name)) capsNamed.add(name);
  }
  const capReads = new Set(
    [
      ...text.matchAll(new RegExp(`\\b(?:caps\\.)?(${CAPABILITY_NAMES.join('|')})\\.(\\w+)`, 'g')),
    ].flatMap((m) => (capsNamed.has(m[1]) ? [`${m[1]}.${m[2]}`] : [])),
  );
  const seesBag = /\bcore\.deps\b|\{[^}]*\bdeps\b[^}]*\}\s*=\s*core\b/.test(text);
  const reach =
    (seesBag ? bagWidth : 0) + [...capsNamed].reduce((sum, name) => sum + capabilityWidth(name), 0);
  moduleRows.push([
    rel(file),
    seesBag ? 'yes' : 'no',
    [...capsNamed].join(', ') || '-',
    reach,
    bagReads.size + capReads.size,
  ]);
}
console.log('## Step modules\n');
table(moduleRows, ['Module', 'Sees the bag', 'Capabilities', 'Reachable', 'Read']);

// 4. The glue that builds the provider's input.
const glue = join(ENGINE, 'factory-flow-runs-provider.ts');
const glueText = read(glue);
const glueFns = [
  'issueDepsOf',
  'splitDepsOf',
  'approvalDepsOf',
  'triageDepsOf',
  'reviewDepsOf',
  'integrationDepsFor',
  'continuationFor',
  'proofFor',
].filter((name) => new RegExp(`function\\s+${name}\\b`).test(glueText));
console.log('## Glue\n');
table(
  [[rel(glue), glueText.split('\n').length - 1, glueFns.length, glueFns.join(', ') || '-']],
  ['File', 'Lines', 'Glue functions', 'Names'],
);
