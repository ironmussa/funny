// Runs fallow over the whole repository and reads its JSON, for the automations'
// checks (`.funny/automations/`). Throws when there is no report: that is not
// "nothing was found".

const FALLOW = './node_modules/.bin/fallow';

/** An entry of a report's `findings`; `Details` is the part of its `details` the caller reads. */
export interface FallowFinding<Details = unknown> {
  rule: string;
  location: { path: string; line?: number };
  details: Details;
}

/** The report of `fallow <args>`; `Report` is the part of it the caller reads. */
export function fallowReport<Report>(args: string[]): Report {
  const run = Bun.spawnSync([FALLOW, ...args, '--quiet', '--format', 'json'], {
    stderr: 'pipe',
  });
  // 1 is "it has findings"; anything else is a failure of fallow itself.
  if (run.exitCode !== 0 && run.exitCode !== 1) {
    throw new Error(`fallow ${args[0]} exited ${run.exitCode}: ${run.stderr.toString().trim()}`);
  }
  return JSON.parse(run.stdout.toString());
}
