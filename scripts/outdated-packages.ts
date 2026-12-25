// The check of `.funny/automations/outdated-packages.yaml`: prints the workspace's
// outdated packages as ONE finding a month, since they are updated all at once
// (docs/guides/dependency-updates.md). Prints nothing when all are up to date.
//
//   bun scripts/outdated-packages.ts
//
// Fails when the registry cannot be read: that is not "up to date".

/** funny keeps 3,500 characters of a finding; the rest of the line needs few. */
const MAX_LIST_CHARS = 3_000;

/** What may break: the major, or below 1.0 the minor. */
const breakingPart = (version: string) => /^(0\.\d+|\d+)/.exec(version)?.[0];

/** The finding for a table of `bun outdated`, or null when it lists no package. */
export function outdatedFinding(table: string, month: string): string | null {
  const breaking = new Set<string>();
  const others = new Set<string>();
  for (const row of table.split('\n')) {
    const [, name, current, , latest] = row.split('|').map((cell) => cell.trim());
    if (!name || !current || !latest || !/^\d/.test(current)) continue;
    // A prerelease in use can be newer than the registry's latest.
    if (Bun.semver.order(current, latest) >= 0) continue;
    const line = `${name.replace(/ \(\w+\)$/, '')} ${current} -> ${latest}`;
    (breakingPart(current) === breakingPart(latest) ? others : breaking).add(line);
  }
  if (breaking.size + others.size === 0) return null;
  const listed: string[] = [];
  let left = MAX_LIST_CHARS;
  for (const line of breaking) {
    left -= line.length + 3;
    if (left < 0) break;
    listed.push(line);
  }
  return JSON.stringify({
    id: `outdated-packages-${month}`,
    mayBreak: breaking.size,
    otherUpdates: others.size,
    breaking: listed,
  });
}

if (import.meta.main) {
  const run = Bun.spawnSync(['bun', 'outdated', '--filter', '*'], { stderr: 'inherit' });
  if (run.exitCode !== 0) process.exit(run.exitCode || 1);
  const finding = outdatedFinding(run.stdout.toString(), new Date().toISOString().slice(0, 7));
  if (finding) console.log(finding);
}
