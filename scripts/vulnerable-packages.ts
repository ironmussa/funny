// The check of `.funny/automations/vulnerable-packages.yaml`: the published advisories
// for the packages this workspace installs, one line of JSON each, the most severe first,
// and the advisories CI is told to ignore although they no longer apply.
//
//   bun scripts/vulnerable-packages.ts
//
// CI fails from "moderate" on, except for the ones `security.yml` ignores; a "low" one
// is only seen here. The issues are public, so a finding has what the advisory already
// says to everybody and nothing about how funny uses the package.
// Fails when the registry gives no report.

import { readFileSync } from 'node:fs';

const WORKFLOW = '.github/workflows/security.yml';
const SEVERITIES = ['critical', 'high', 'moderate', 'low'];

/** An advisory of `bun audit --json`, under the name of its package. */
export interface Advisory {
  url: string;
  title: string;
  severity: string;
  vulnerable_versions: string;
}

export type AuditReport = Readonly<Record<string, readonly Advisory[]>>;

/** The advisories a workflow tells `bun audit` to ignore. */
export const ignoredIn = (workflow: string): string[] => [
  ...new Set([...workflow.matchAll(/--ignore[ =](GHSA-[\w-]+)/g)].map(([, id = '']) => id)),
];

/** The versions of a package in `bun.lock`. */
export const installedVersions = (lock: string, name: string): string[] => [
  ...new Set(
    [...lock.matchAll(/^\s+"[^"]+": \["((?:@[^/"]+\/)?[^@"]+)@(\d[^"]*)"/gm)].flatMap(
      ([, found, version = '']) => (found === name ? [version] : []),
    ),
  ),
];

/** The findings of a report. */
export function vulnerableFindings(
  report: AuditReport,
  ignored: readonly string[],
  lock: string,
): string[] {
  const advisories = Object.entries(report).flatMap(([name, all]) =>
    all.map((advisory) => ({ name, advisory, ghsa: advisory.url.split('/').at(-1) ?? '' })),
  );
  const present = new Set(advisories.map(({ ghsa }) => ghsa));
  const found = advisories
    .toSorted(
      (a, b) =>
        SEVERITIES.indexOf(a.advisory.severity) - SEVERITIES.indexOf(b.advisory.severity) ||
        a.name.localeCompare(b.name) ||
        a.ghsa.localeCompare(b.ghsa),
    )
    .map(({ name, advisory, ghsa }) => ({
      id: `vulnerable-package:${name}:${ghsa}`,
      severity: advisory.severity,
      title: advisory.title.slice(0, 300),
      vulnerable: advisory.vulnerable_versions,
      installed: installedVersions(lock, name).slice(0, 10),
      ignoredInCI: ignored.includes(ghsa),
      url: advisory.url,
    }));
  const stale = ignored.flatMap((ghsa) =>
    present.has(ghsa) ? [] : { id: `unneeded-ignore:${ghsa}`, file: WORKFLOW },
  );
  return [...found, ...stale].map((finding) => JSON.stringify(finding));
}

if (import.meta.main) {
  const run = Bun.spawnSync([process.execPath, 'audit', '--json'], { stderr: 'pipe' });
  const output = run.stdout.toString().trim();
  // It exits 1 both with advisories and without an answer: only the first prints a report.
  if (!output.startsWith('{')) {
    throw new Error(`bun audit exited ${run.exitCode}: ${run.stderr.toString().trim()}`);
  }
  const report: AuditReport = JSON.parse(output);
  const ignored = ignoredIn(readFileSync(WORKFLOW, 'utf8'));
  for (const finding of vulnerableFindings(report, ignored, readFileSync('bun.lock', 'utf8'))) {
    console.log(finding);
  }
}
