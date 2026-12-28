// The check of `.funny/automations/stale-docs.yaml`: what the guides name that this
// checkout no longer has, one line of JSON each.
//
//   bun scripts/stale-docs.ts
//
// The id is `stale-doc:<document>:<name>`, and `kind` says what the name is: a `path`,
// a `file`, a `command` (`bun run <script>`) or a `symbol` (a function, a type, a
// variable of the environment). Only names between backticks, or in a command.
//
// Plans, reports and decisions (docs/plans, docs/reports, docs/adr, openspec) tell what
// was true then, so they are not read. Links are the work of link-check.yml.

import { readFileSync } from 'node:fs';

import { git } from './lib/git-history';

const DOCUMENTS = [
  ...['CLAUDE.md', 'AGENTS.md', 'INSTALL.md', 'README.md', 'GLOSSARY.md', 'openwiki', 'protocol'],
  ...['docs/guides', 'docs/agents', 'docs/architecture', 'packages/*.md'],
  ':!*/CHANGELOG.md',
  ':!*/vendor/*',
  // Examples of models: the names in them are of no code.
  ':!packages/evflow/docs/*',
];
/** Where a name still counts as used. Not the documents themselves. */
const CODE = ['.', ':!*.md', ':!openspec', ':!docs', ':!bun.lock', ':!spikes'];
const BINARY = /\.(?:png|jpe?g|svg|ico|gif|webp|woff2?|binpb|wasm|gz|zip|mp4|pdf|icns|node)$/;

const PATH = /^(?:packages|scripts|docs|openwiki|e2e|protocol|formal|\.github|\.funny)\/[\w@./-]+$/;
const FILE = /^[\w.-]+\.(?:tsx?|mjs|sh|json|ya?ml|toml)$/;
/** The end of a path, as `git/worktree.ts`. */
const PATH_END = /^[\w.@-]+(?:\/[\w.@-]+)+\.(?:tsx?|mjs|sh|ya?ml|toml)$/;
/** camelCase, PascalCase of two words or more, or a variable of the environment. */
const SYMBOL = /^(?:[a-z]+[A-Z]\w*|(?:[A-Z][a-z\d]+){2,}|[A-Z][A-Z\d]*_[A-Z\d_]+)(?:\(\))?$/;
const COMMAND = /\bbun run (?:--cwd \S+ )?([a-z][\w-]*(?::[\w-]+)*)(?![\w./])/g;

/** A path as the guides write it: `server/lib/x.ts` for `packages/server/src/lib/x.ts`. */
export const shortPath = (path: string) =>
  path
    .replace(/^@\//, 'client/')
    .replace(/^(?:@funny|packages)\//, '')
    .replace(/(^|\/)src\//, '$1');

export interface Repository {
  /** The files and folders git tracks. */
  paths: ReadonlySet<string>;
  /** The same files by their `shortPath`, each after a `/`. */
  shortPaths: readonly string[];
  /** The names of those files. */
  names: ReadonlySet<string>;
  /** The scripts of every package.json. */
  scripts: ReadonlySet<string>;
  /** The text of the code. */
  code: string;
  /** The words of that text. */
  words: ReadonlySet<string>;
}

type Kind = 'path' | 'file' | 'symbol' | 'command';

/** What a name between backticks is, when the repository does not have it. */
export function missingKind(name: string, repository: Repository): Kind | undefined {
  if (PATH.test(name)) {
    return repository.paths.has(name.replace(/\/$/, '')) ? undefined : 'path';
  }
  if (PATH_END.test(name)) {
    const end = `/${shortPath(name)}`;
    return repository.shortPaths.some((path) => path.endsWith(end)) ? undefined : 'path';
  }
  // A file funny writes when it runs is named in the code.
  if (FILE.test(name)) {
    return repository.names.has(name) || repository.code.includes(name) ? undefined : 'file';
  }
  if (!SYMBOL.test(name)) return undefined;
  return repository.words.has(name.replace('()', '')) ? undefined : 'symbol';
}

/** The findings of one document. */
export function staleFindings(document: string, text: string, repository: Repository): string[] {
  const found = new Map<string, { kind: Kind; lines: number[] }>();
  const add = (name: string, kind: Kind, line: number) => {
    const known = found.get(name) ?? { kind, lines: [] };
    if (!known.lines.includes(line)) known.lines.push(line);
    found.set(name, known);
  };
  let isBlock = false;
  for (const [at, row] of text.split('\n').entries()) {
    if (/^\s*```/.test(row)) isBlock = !isBlock;
    for (const [, script = ''] of row.matchAll(COMMAND)) {
      if (!repository.scripts.has(script)) add(`bun run ${script}`, 'command', at + 1);
    }
    if (isBlock) continue;
    for (const [, name = ''] of row.matchAll(/`([^`]+)`/g)) {
      const kind = missingKind(name, repository);
      if (kind) add(name, kind, at + 1);
    }
  }
  return [...found].map(([name, { kind, lines }]) =>
    JSON.stringify({ id: `stale-doc:${document}:${name}`, kind, lines: lines.slice(0, 10) }),
  );
}

/** The paths git is told to ignore: what a build makes is not in the repository and is not stale. */
function withoutIgnored(findings: readonly string[]): string[] {
  const paths = findings.flatMap((finding) => {
    const { id, kind }: { id: string; kind: Kind } = JSON.parse(finding);
    return kind === 'path' ? [id.split(':').at(-1) ?? ''] : [];
  });
  if (paths.length === 0) return [...findings];
  const run = Bun.spawnSync(['git', 'check-ignore', '--no-index', ...paths]);
  // 1 is "it ignores none of them".
  if (run.exitCode > 1) throw new Error(`git check-ignore: ${run.stderr.toString().trim()}`);
  const ignored = run.stdout.toString().split('\n').filter(Boolean);
  return findings.filter((finding) => !ignored.some((path) => finding.includes(`:${path}"`)));
}

function readRepository(): Repository {
  const files = git('ls-files').split('\n').filter(Boolean);
  const paths = new Set(files);
  for (const file of files) {
    for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
      paths.add(file.slice(0, end));
    }
  }
  const code = git('ls-files', '--', ...CODE)
    .split('\n')
    .filter((file) => file && !BINARY.test(file))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const scripts = files
    .filter((file) => /(?:^|\/)package\.json$/.test(file))
    .flatMap((file) => {
      const manifest: { scripts?: Record<string, string> } = JSON.parse(readFileSync(file, 'utf8'));
      return Object.keys(manifest.scripts ?? {});
    });
  return {
    ...{ paths, code, scripts: new Set(scripts) },
    shortPaths: files.map((file) => `/${shortPath(file)}`),
    names: new Set(files.map((file) => file.slice(file.lastIndexOf('/') + 1))),
    words: new Set(code.match(/[A-Za-z_]\w*/g)),
  };
}

if (import.meta.main) {
  const documents = git('ls-files', '--', ...DOCUMENTS)
    .split('\n')
    .filter((file) => file.endsWith('.md'));
  if (!documents.includes('CLAUDE.md')) throw new Error('no document was found');
  const repository = readRepository();
  const findings = documents.flatMap((document) =>
    staleFindings(document, readFileSync(document, 'utf8'), repository),
  );
  for (const finding of withoutIgnored(findings)) console.log(finding);
}
