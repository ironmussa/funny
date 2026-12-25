// The check of `.funny/automations/old-suppressions.yaml`: prints the exceptions
// that were left behind: the comments that turn off a rule that reports nothing
// there any more, as one finding; the baselines of `.fitness/`; and the comments
// that turn a rule off and `TODO`s written 90 days ago or more, the oldest first.
//
//   bun scripts/old-suppressions.ts
//
// An old comment is one finding per file and rule. The lines and the day are beside the `id`, not
// in it: code that moves is not a new finding.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { dayOf, daysAgo } from './lib/abbacchio-query';
import { type DatedLine, datedLines, linesMatching } from './lib/line-history';

const MIN_AGE_DAYS = 90;
const MAX_PLACES = 10;
const MAX_REASON_CHARS = 200;
/** funny keeps 3,500 characters of a finding; the rest of the line needs few. */
const MAX_LIST_CHARS = 3_000;
const BASELINES = '.fitness';

const DIRECTIVES =
  '(oxlint|eslint|react-doctor)-disable|fallow-ignore|@ts-(ignore|expect-error|nocheck)|(ui-rules|factory-vocabulary)-allow:';
const TODO = '(TODO|FIXME|HACK|XXX)\\b';
/** Where nobody writes the comment: vendored code, and what a generator prints. */
const PATHS = [
  '*.ts',
  '*.tsx',
  '*.js',
  '*.mjs',
  '*.css',
  ...['*/vendor/*', '*/generated/*', '*.d.ts', 'packages/native-git/index.js'].map(
    (path) => `:!${path}`,
  ),
  ...['tools', 'spikes', 'formal'].map((path) => `:!${path}`),
];

/** A comment from its opening: a directive inside a string or a regular expression is not one. */
const COMMENT =
  /(?:^|\s|\{)(?:\/\/|\/\*+)\s*((?:(?:oxlint|eslint|react-doctor)-disable|fallow-ignore)[\w-]*|@ts-(?:ignore|expect-error|nocheck)|(?:ui-rules|factory-vocabulary)-allow:|(?:TODO|FIXME|HACK|XXX)\b)(.*)$/;

const TEST_FILE = /(^|\/)(__tests__|type-tests|e2e)\//;
/** Every table is declared in both dialects, so these copies stay. */
const TABLES = /^packages\/shared\/src\/db\/schema/;

export interface Suppression {
  /** What it turns off: `eslint-disable max-lines`, `@ts-ignore`, `TODO`. */
  rule: string;
  reason?: string;
}

/** The suppression a line has, or null. */
export function suppressionIn({
  file,
  text,
}: Pick<DatedLine, 'file' | 'text'>): Suppression | null {
  const comment = COMMENT.exec(text);
  if (!comment?.[1]) return null;
  // A test's `@ts-expect-error` is an assertion: the compiler fails when it is not needed.
  if (comment[1] === '@ts-expect-error' && TEST_FILE.test(file)) return null;
  const kind = comment[1].replace(/-(next-line|line|file|start|end)$/, '').replace(/:$/, '');
  const rest = (comment[2] ?? '').replace(/\s*\*\/\s*\}?\s*$/, '').trim();
  const takesRules = /-disable$|-ignore$/.test(kind) && !kind.startsWith('@');
  const [rules = '', ...reason] = takesRules ? rest.split(/\s+--\s+/) : ['', rest];
  if (kind === 'fallow-ignore' && rules === 'code-duplication' && TABLES.test(file)) return null;
  const why = reason.join(' -- ').replace(/^[\s:—-]+/, '');
  return {
    rule: [kind, rules].filter(Boolean).join(' '),
    ...(why && { reason: why.slice(0, MAX_REASON_CHARS) }),
  };
}

/** The place of a line, as the linter's report and this script both name it. */
const placeOf = (file: string, line: number) => `${file}:${line}`;

/** React Doctor runs these rules too and reads the same comments: only it knows if one is needed. */
const REACT_DOCTOR_RULES = /\b(react|react-dom|react-doctor|jsx-a11y)\//;

/** ONE finding for the comments the linter does not need: one pull request removes them all. */
function unusedFinding(lines: readonly DatedLine[]): string[] {
  if (lines.length === 0) return [];
  let left = MAX_LIST_CHARS;
  const places = lines.flatMap(({ file, line }) => {
    const place = placeOf(file, line);
    left -= place.length + 3;
    return left < 0 ? [] : [place];
  });
  return [JSON.stringify({ id: 'unused-suppressions', count: lines.length, places })];
}

/** The findings for the dated lines. `unused`: the places where the linter says the rule reports nothing. */
export function suppressionFindings(
  lines: readonly DatedLine[],
  unused: ReadonlySet<string>,
  oldest: string,
): string[] {
  const all = lines.flatMap((line) => {
    const suppression = suppressionIn(line);
    if (!suppression) return [];
    const isUnused =
      unused.has(placeOf(line.file, line.line)) && !REACT_DOCTOR_RULES.test(suppression.rule);
    return [{ ...line, ...suppression, isUnused }];
  });
  const old = all.filter(({ isUnused, since }) => !isUnused && since <= oldest);
  const findings = [...Map.groupBy(old, ({ rule, file }) => `${rule}:${file}`)]
    .map(([id, places]) => ({
      id: `suppression:${id}`,
      since: places.map(({ since }) => since).sort()[0] ?? '',
      count: places.length,
      places: places
        .slice(0, MAX_PLACES)
        .map(({ line, reason }) => ({ line, ...(reason && { reason }) })),
    }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id))
    .map((finding) => JSON.stringify(finding));
  return [...unusedFinding(all.filter(({ isUnused }) => isUnused)), ...findings];
}

/** The finding for a baseline, or null when it excuses nothing. */
export function baselineFinding(path: string, content: string): string | null {
  const excused = content.split('\n').filter((line) => line.trim() && !line.startsWith('#')).length;
  const refreshed = /^# Last refreshed: (\S+)/m.exec(content)?.[1]?.slice(0, 10);
  if (excused === 0) return null;
  return JSON.stringify({ id: `baseline:${path}`, excused, ...(refreshed && { refreshed }) });
}

/** The places of the comments the linter does not need any more. */
async function unusedDirectives(): Promise<Set<string>> {
  const run = Bun.spawn(
    [
      ...[process.execPath, 'scripts/bun-lint.ts', '--report-unused-disable-directives'],
      ...['--format=json', '.'],
    ],
    { stdout: 'pipe', stderr: 'inherit' },
  );
  const output = await new Response(run.stdout).text();
  // 1 is "it has errors", which `bun run lint` is there to say.
  if ((await run.exited) > 1) throw new Error(`bun lint exited ${run.exitCode}`);
  const report: {
    number_of_files: number;
    diagnostics: { message: string; filename: string; labels: { span: { line: number } }[] }[];
  } = JSON.parse(output);
  if (!report.number_of_files) throw new Error('bun lint read no file');
  return new Set(
    report.diagnostics
      .filter(({ message }) => /^Unused .*directive/.test(message))
      .flatMap(({ filename, labels }) => labels.map(({ span }) => placeOf(filename, span.line))),
  );
}

if (import.meta.main) {
  const [unused, lines] = await Promise.all([
    unusedDirectives(),
    linesMatching(`${DIRECTIVES}|${TODO}`, PATHS).then((matches) =>
      datedLines(matches.filter((line) => suppressionIn(line))),
    ),
  ]);
  for (const name of readdirSync(BASELINES).sort()) {
    const path = join(BASELINES, name);
    const finding = baselineFinding(path, readFileSync(path, 'utf8'));
    if (finding) console.log(finding);
  }
  const oldest = dayOf(daysAgo(MIN_AGE_DAYS));
  for (const finding of suppressionFindings(lines, unused, oldest)) console.log(finding);
}
