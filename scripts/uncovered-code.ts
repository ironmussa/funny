// The check of `.funny/automations/uncovered-code.yaml`: prints one finding per
// file with much logic that no test reaches, the most branches first.
//
//   bun scripts/uncovered-code.ts
//
// "Reaches" is by imports, directly or through other files. It is not the
// coverage of a run: a file that a test only loads counts as reached, and one
// that a test starts as a process, or a browser test uses, does not. It needs
// no suite to run, so it is quick and gives the same answer each time.

import { NOT_PRODUCT_CODE } from './fallow-dupes';
import { type FallowFinding, fallowReport } from './lib/fallow-report';

/** Paths through the file's functions. A file with fewer has little to test. */
const MIN_BRANCHES = 40;
/** Development tools and benchmarks: nobody runs them in production. */
const NOT_SHIPPED = /^scripts\/|\/scripts\/|benchmark/;

/** A file of a `fallow health --file-scores` report. */
export interface FileScore {
  path: string;
  lines: number;
  function_count: number;
  total_cyclomatic: number;
  fan_in: number;
}

/** The findings for the files no test reaches. */
export function uncoveredFindings(
  untested: readonly string[],
  scores: readonly FileScore[],
): string[] {
  const unreached = new Set(untested);
  return scores
    .filter(
      ({ path, total_cyclomatic }) =>
        unreached.has(path) &&
        total_cyclomatic >= MIN_BRANCHES &&
        !NOT_PRODUCT_CODE.test(path) &&
        !NOT_SHIPPED.test(path),
    )
    .sort((a, b) => b.total_cyclomatic - a.total_cyclomatic || a.path.localeCompare(b.path))
    .map(({ path, lines, function_count, total_cyclomatic, fan_in }) =>
      JSON.stringify({
        id: `uncovered-file:${path}`,
        lines,
        functions: function_count,
        branches: total_cyclomatic,
        importedBy: fan_in,
      }),
    );
}

if (import.meta.main) {
  const report = fallowReport<{
    findings?: FallowFinding[];
    coverage_gaps?: { summary: { covered_files: number } };
    file_scores?: FileScore[];
  }>(['health', '--coverage-gaps', '--file-scores']);
  // No covered file at all: fallow did not find the tests.
  if (
    !report.findings ||
    !report.coverage_gaps?.summary.covered_files ||
    !report.file_scores?.length
  ) {
    throw new Error('fallow health found no tests');
  }
  const untested = report.findings
    .filter(({ rule }) => rule === 'untested-file')
    .map(({ location }) => location.path);
  for (const finding of uncoveredFindings(untested, report.file_scores)) console.log(finding);
}
