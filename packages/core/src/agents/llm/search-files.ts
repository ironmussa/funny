import { execute, type ProcessResult } from '../../git/process.js';

const SEARCH_TIMEOUT_MS = 15_000;

interface SearchFilesInput {
  pattern: string;
  path?: string;
  fileGlob?: string;
}

/**
 * The agent's `grep` tool: ripgrep, or `grep -r` on a machine without it.
 *
 * ripgrep also exits non-zero when it finds nothing, so only a missing
 * executable selects the fallback: `grep` reads ignored directories and can
 * take longer than the tool's timeout. Values are passed as arguments, never
 * through a shell, so a quote in a path or a glob is just a character.
 */
export async function searchFiles(cwd: string, input: SearchFilesInput): Promise<string> {
  const options = { cwd, timeout: SEARCH_TIMEOUT_MS, reject: false };
  try {
    return searchOutput(await execute('rg', ripgrepArgs(input), options));
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    if (!missing) throw error;
    return searchOutput(await execute('grep', grepArgs(input), options));
  }
}

function ripgrepArgs({ pattern, path, fileGlob }: SearchFilesInput): string[] {
  const glob = fileGlob ? [`--glob=${fileGlob}`] : [];
  const flags = ['--line-number', '--no-heading', '--color=never', ...glob];
  return [...flags, `--regexp=${pattern}`, '--', path ?? '.'];
}

function grepArgs({ pattern, path, fileGlob }: SearchFilesInput): string[] {
  const include = fileGlob ? [`--include=${fileGlob}`] : [];
  // -E and the skipped directories keep it close to what ripgrep would answer.
  const flags = ['-r', '-n', '-I', '-E', '--exclude-dir=.git', '--exclude-dir=node_modules'];
  return [...flags, ...include, '-e', pattern, '--', path ?? '.'];
}

/** Both tools exit 0 with matches, 1 without, and 2 on an error (maybe after some matches). */
function searchOutput({ stdout, stderr, exitCode }: ProcessResult): string {
  if (exitCode <= 1) return stdout || 'No matches.';
  const problem = `Error: ${stderr.trim() || `search failed (exit code ${exitCode})`}`;
  return stdout ? `${stdout}\n${problem}` : problem;
}
