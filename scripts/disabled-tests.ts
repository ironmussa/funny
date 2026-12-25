// The check of `.funny/automations/disabled-tests.yaml`: prints one finding per
// test that never runs, the oldest first: one that is skipped, to do or expected
// to fail, and one that runs only when an environment variable is set.
//
//   bun scripts/disabled-tests.ts
//
// A test that is skipped for the platform, for a missing program or when a
// variable IS set is not one: it runs somewhere.

import { readFileSync } from 'node:fs';

import { type DatedLine, datedLines, linesMatching } from './lib/line-history';

const TEST_FILES = ['*.test.ts', '*.test.tsx', '*.spec.ts', '*.spec.tsx', ':!tools', ':!spikes'];
/** At the start of a statement: a test about these markers has them inside a string. */
const MARKERS =
  '(describe|test|it)\\.(skip|todo|fixme|failing|if|skipIf|runIf|todoIf)\\b|x(it|test|describe)\\(';

const OFF =
  /^(?:(?:describe|test|it)\.(skip|todo|fixme|failing)(?:\.each\(.*\))?|x(?:it|test|describe))\s*\(\s*(?:(['"`])(.+?)\2)?/;
const CONDITIONAL = /^(?:describe|test|it)\.(if|skipIf|runIf|todoIf)\((.+?)\)*\(?$/;
/** `const suite = RUN ? describe : describe.skip`, which may start on the line before. */
const CHOSEN =
  /^(?:const \w+ = )?(?!['"`])(.+?)\?\s*(?:describe|test|it)\s*:\s*(?:describe|test|it)\.skip\b/;

/** A read of a variable; an odd number of `!` before it means "when it is not set". */
const READ = /(!*)\s*process\.env\.(\w+)/;

/** The variable that has to be set for `condition` to hold, itself or through a constant of the file. */
function variableNeeded(condition: string, wanted: boolean, source: string): string | undefined {
  const constant = /^[\s(]*(!*)(\w+)[\s)]*$/.exec(condition);
  const value =
    constant &&
    new RegExp(`const ${constant[2]}\\s*=([^;]*process\\.env\\.\\w+)`).exec(source)?.[1];
  const read = READ.exec(value ?? condition);
  if (!read) return undefined;
  const negations = (read[1]?.length ?? 0) + (value ? (constant?.[1]?.length ?? 0) : 0);
  return (negations % 2 === 0) === wanted ? read[2] : undefined;
}

/** What keeps the test of a marked line from running, or null. */
export function disabledBy(
  text: string,
  source: string,
): { test?: string; marker: string } | { variable: string } | null {
  const off = OFF.exec(text);
  if (off) return { marker: off[1] ?? 'x', ...(off[3] && { test: off[3] }) };
  const conditional = CONDITIONAL.exec(text);
  const condition = conditional?.[2] ?? CHOSEN.exec(text)?.[1];
  if (!condition) return null;
  const runsWhenTrue = !conditional || !/^(skip|todo)If$/.test(conditional[1] ?? '');
  const variable = variableNeeded(condition, runsWhenTrue, source);
  return variable ? { variable } : null;
}

/** The findings for the marked lines; `sourceOf` reads a file. */
export function disabledFindings(
  lines: readonly DatedLine[],
  sourceOf: (file: string) => string,
): string[] {
  const found = lines.flatMap((line) => {
    const disabled = disabledBy(line.text, sourceOf(line.file));
    if (!disabled) return [];
    if ('variable' in disabled) {
      return [{ ...line, id: `test-needs-variable:${disabled.variable}`, detail: {} }];
    }
    const { test, marker } = disabled;
    return [{ ...line, id: `disabled-test:${line.file}:${test ?? marker}`, detail: { marker } }];
  });
  return [...Map.groupBy(found, ({ id }) => id)]
    .map(([id, places]) => ({
      id,
      since: places.map(({ since }) => since).sort()[0] ?? '',
      ...places[0]?.detail,
      places: places.map(({ file, line }) => `${file}:${line}`),
    }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id))
    .map((finding) => JSON.stringify(finding));
}

if (import.meta.main) {
  const tests = await linesMatching('(describe|test|it)\\(', TEST_FILES);
  if (tests.length === 0) throw new Error('no test was found');
  const marked = await datedLines(await linesMatching(MARKERS, TEST_FILES));
  for (const finding of disabledFindings(marked, (file) => readFileSync(file, 'utf8'))) {
    console.log(finding);
  }
}
