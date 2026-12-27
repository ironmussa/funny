// The check of `.funny/automations/old-duplicates.yaml`: prints one finding per
// set of files that share large copies of product code, the most copied lines
// first. The hooks and CI stop a NEW copy (scripts/fallow-dupes.ts); this lists
// the ones from before, with the same size and the same exceptions.
//
//   bun scripts/old-duplicates.ts
//
// A finding is known by its product files: the fingerprint of a copy changes with any
// edit of it.

import {
  cloneGroups,
  type CloneGroup,
  MAX_COPIED_LINES,
  mustBeShared,
  NOT_PRODUCT_CODE,
} from './fallow-dupes';
import { type FallowFinding, fallowReport } from './lib/fallow-report';

/** Keeps a finding within the 3,500 characters funny keeps of it. */
const MAX_COPIES = 6;
const MAX_PLACES = 5;

const linesOf = (groups: readonly CloneGroup[]) =>
  groups.reduce((sum, group) => sum + group.line_count, 0);

/** The findings for the clone groups of a `fallow duplication` report. */
export function duplicateFindings(groups: readonly CloneGroup[]): string[] {
  const large = groups.filter(
    (group) => group.line_count >= MAX_COPIED_LINES && mustBeShared(group),
  );
  const byFiles = Map.groupBy(large, ({ instances }) =>
    [...new Set(instances.map(({ file }) => file))]
      .filter((file) => !NOT_PRODUCT_CODE.test(file))
      .sort()
      .join(' + '),
  );
  return [...byFiles]
    .sort(([a, x], [b, y]) => linesOf(y) - linesOf(x) || a.localeCompare(b))
    .map(([files, copies]) =>
      JSON.stringify({
        id: `duplicate:${files}`,
        copies: copies.length,
        largest: copies
          .toSorted(
            (a, b) => b.line_count - a.line_count || a.fingerprint.localeCompare(b.fingerprint),
          )
          .slice(0, MAX_COPIES)
          .map(({ line_count, instances }) => ({
            lines: line_count,
            places: instances
              .slice(0, MAX_PLACES)
              .map(({ file, start_line, end_line }) => `${file}:${start_line}-${end_line}`),
          })),
      }),
    );
}

if (import.meta.main) {
  const report = fallowReport<{
    findings?: FallowFinding<CloneGroup>[];
    stats?: { total_files: number };
  }>(['duplication', '--no-fragments']);
  if (!report.findings || !report.stats?.total_files) {
    throw new Error('fallow duplication read no file');
  }
  for (const finding of duplicateFindings(cloneGroups(report.findings))) console.log(finding);
}
