// The check of `.funny/automations/complex-files.yaml`: prints one finding per
// file that has a very complex function AND changes often, the most complex
// first. A complex file nobody touches costs little, so it is not one.
//
//   bun scripts/complex-files.ts
//
// fallow's own hotspot score is not used: it is relative to the worst file, and
// it puts first small files where each line is a function.

import { NOT_PRODUCT_CODE } from './fallow-dupes';
import { type FallowFinding, fallowReport } from './lib/fallow-report';

/** Twice the limit from which fallow reports a function (15). */
const MIN_COGNITIVE = 30;
/** Commits in fallow's window, the six months before the last commit. */
const MIN_COMMITS = 20;
const MAX_FUNCTIONS = 5;

/** A function of a `fallow health --complexity` report. */
export interface ComplexFunction {
  path: string;
  name: string;
  line: number;
  line_count: number;
  cyclomatic: number;
  cognitive: number;
}

/** A file of a `fallow health --hotspots` report. */
export interface ChangedFile {
  path: string;
  commits: number;
  fan_in: number;
}

/**
 * The functions of a report's findings, each one once: fallow has one finding
 * per limit a function passes (cyclomatic, cognitive, CRAP), with the same details.
 */
export function complexFunctions(
  findings: readonly FallowFinding<ComplexFunction>[],
): ComplexFunction[] {
  const functions = new Map<string, ComplexFunction>();
  for (const { rule, details } of findings) {
    if (!/^high-.*-(complexity|score)$/.test(rule)) continue;
    functions.set(`${details.path}:${details.line}:${details.name}`, details);
  }
  return [...functions.values()];
}

/** The findings for the functions and the files of one report. */
export function complexFindings(
  functions: readonly ComplexFunction[],
  files: readonly ChangedFile[],
): string[] {
  const changed = new Map(files.map((file) => [file.path, file]));
  return [...Map.groupBy(functions, ({ path }) => path)]
    .flatMap(([path, all]) => {
      const file = changed.get(path);
      const sorted = all.toSorted((a, b) => b.cognitive - a.cognitive || a.line - b.line);
      const worst = sorted[0]?.cognitive ?? 0;
      if (!file || file.commits < MIN_COMMITS || worst < MIN_COGNITIVE) return [];
      return NOT_PRODUCT_CODE.test(path) ? [] : [{ path, file, sorted, worst }];
    })
    .sort((a, b) => b.worst - a.worst || a.path.localeCompare(b.path))
    .map(({ path, file, sorted }) =>
      JSON.stringify({
        id: `complex-file:${path}`,
        commitsIn6Months: file.commits,
        importedBy: file.fan_in,
        functions: sorted
          .slice(0, MAX_FUNCTIONS)
          .map(({ name, line, line_count, cognitive, cyclomatic }) => ({
            name,
            line,
            lines: line_count,
            cognitive,
            cyclomatic,
          })),
      }),
    );
}

if (import.meta.main) {
  const report = fallowReport<{
    findings?: FallowFinding<ComplexFunction>[];
    hotspots?: ChangedFile[];
    hotspot_summary?: { shallow_clone: boolean };
  }>(['health', '--complexity', '--hotspots', '--since', '6m']);
  if (!report.findings || !report.hotspots?.length) throw new Error('fallow health read no file');
  // Without the history, nothing "changes often".
  if (report.hotspot_summary?.shallow_clone !== false) throw new Error('this clone is shallow');
  for (const finding of complexFindings(complexFunctions(report.findings), report.hotspots))
    console.log(finding);
}
