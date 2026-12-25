// When a line of a file was last written, from `git blame`, and the lines of the
// repository that match a pattern. For the automations' checks.

import { dayOf } from './abbacchio-query';

const PARALLEL_BLAMES = 4;

export interface SourceLine {
  file: string;
  line: number;
  text: string;
}

export interface DatedLine extends SourceLine {
  /** The UTC day of the commit that wrote it, as `2026-12-25`. */
  since: string;
}

async function git(args: string[], okStatuses: number[]): Promise<string> {
  const run = Bun.spawn(['git', '-c', 'core.quotePath=false', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [output, error] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  const status = await run.exited;
  if (!okStatuses.includes(status)) {
    throw new Error(`git ${args[0]} exited ${status}: ${error.trim()}`);
  }
  return output;
}

/** The tracked lines that match an extended regular expression, in the files of `pathspecs`. */
export async function linesMatching(pattern: string, pathspecs: string[]): Promise<SourceLine[]> {
  // 1 is "no line matches".
  const output = await git(['grep', '-nIzE', pattern, '--', ...pathspecs], [0, 1]);
  return output
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [file = '', line, ...text] = row.split('\0');
      return { file, line: Number(line), text: text.join('\0').trim() };
    });
}

/** The day each line was written, by line number, from `git blame --line-porcelain`. */
export function blamedDays(porcelain: string): Map<number, string> {
  const days = new Map<number, string>();
  let line = 0;
  for (const row of porcelain.split('\n')) {
    const header = /^[0-9a-f]{40} \d+ (\d+)/.exec(row);
    if (header) line = Number(header[1]);
    const time = /^author-time (\d+)$/.exec(row);
    if (time) days.set(line, dayOf(Number(time[1]) * 1000));
  }
  return days;
}

/** The same lines with the day each was written. Fails in a shallow clone, where every line looks new. */
export async function datedLines(lines: readonly SourceLine[]): Promise<DatedLine[]> {
  if ((await git(['rev-parse', '--is-shallow-repository'], [0])).trim() !== 'false') {
    throw new Error('the age of a line needs the whole history, and this clone is shallow');
  }
  const byFile = Map.groupBy(lines, ({ file }) => file);
  const files = [...byFile.keys()];
  const days = new Map<string, Map<number, string>>();
  const blameNext = async (): Promise<void> => {
    for (let file = files.pop(); file !== undefined; file = files.pop()) {
      const ranges = (byFile.get(file) ?? []).flatMap(({ line }) => ['-L', `${line},${line}`]);
      days.set(
        file,
        blamedDays(await git(['blame', '--line-porcelain', ...ranges, '--', file], [0])),
      );
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_BLAMES }, blameNext));
  return lines.map((source) => {
    const since = days.get(source.file)?.get(source.line);
    if (!since) throw new Error(`git blame gave no date for ${source.file}:${source.line}`);
    return { ...source, since };
  });
}
