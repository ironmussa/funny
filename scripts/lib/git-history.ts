// The commits of this checkout, for the automations' checks.

export interface Commit {
  sha: string;
  /** When it reached the branch, in milliseconds. */
  at: number;
  subject: string;
  body: string;
  files: string[];
}

const FIELD = '\u001f';
const RECORD = '\u001e';

/** What a git command prints; throws when it fails. */
export function git(...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args]);
  if (!run.success) throw new Error(`git ${args[0]}: ${run.stderr.toString().trim()}`);
  return run.stdout.toString();
}

/** The commits in the output of `git log` with the format of `commitsIn`. */
export const parseLog = (log: string): Commit[] =>
  log
    .split(RECORD)
    .slice(1)
    .map((record) => {
      const [sha = '', seconds, subject = '', body = '', files = ''] = record.split(FIELD);
      return {
        ...{ sha, subject, body, at: Number(seconds) * 1000 },
        files: files.split('\n').filter(Boolean),
      };
    });

/** The commits of a range, newest first. Throws in a clone without the whole history. */
export function commitsIn(range: string): Commit[] {
  if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') {
    throw new Error('this clone does not have the whole history');
  }
  const format = ['%h', '%ct', '%s', '%b', ''].join(FIELD);
  return parseLog(git('log', '--no-renames', '--name-only', `--format=${RECORD}${format}`, range));
}
