/**
 * What an agent is told about a sparse checkout (openspec
 * worktree-sparse-checkout): the paths `worktree.exclude` left off disk, read
 * from the checkout itself, so the block shows what is really there even when
 * `.funny.json` changed later or the agent widened its checkout.
 */
import { gitRead } from '@funny/core/git';
import { sparseExcludePatterns } from '@funny/shared/funny-config-schema';

/** At most this many paths are listed in the system prompt. */
export const SPARSE_BLOCK_MAX_PATHS = 50;

/**
 * The excluded paths of a non-cone sparse-checkout file's lines (`!/<path>`).
 * Each is checked again by the `.funny.json` validator, since the file can be
 * edited from the checkout; other lines (`/*`, includes) are not exclusions.
 */
export function excludedPathsOfSparseList(lines: readonly string[]): string[] {
  const exclusion = (line: string) => {
    const trimmed = line.trim();
    return trimmed.startsWith('!/') ? [trimmed.slice(2)] : [];
  };
  const entries = lines.flatMap(exclusion);
  return sparseExcludePatterns({ worktree: { exclude: entries } }).patterns.flatMap(exclusion);
}

/**
 * The paths a checkout leaves out, or an empty list when it is not sparse
 * (`git sparse-checkout list` fails there) or cannot be read.
 */
export async function readSparseExcludedPaths(cwd: string): Promise<string[]> {
  const listed = await gitRead(['sparse-checkout', 'list'], { cwd, reject: false }).catch(
    () => null,
  );
  if (!listed || listed.exitCode !== 0) return [];
  return excludedPathsOfSparseList(listed.stdout.split('\n'));
}

/** The `[SPARSE CHECKOUT]` block of the system prompt, or undefined for a full checkout. */
export function sparseCheckoutPromptBlock(paths: readonly string[]): string | undefined {
  if (paths.length === 0) return undefined;
  const shown = paths.slice(0, SPARSE_BLOCK_MAX_PATHS);
  const more = paths.length - shown.length;
  return [
    '[SPARSE CHECKOUT]',
    'This worktree is a sparse checkout. These paths exist in the repository and in every commit, but their files are not on disk:',
    ...shown.map((path) => `- ${path}`),
    ...(more > 0 ? [`- …and ${more} more (\`git sparse-checkout list\`)`] : []),
    'Do not treat them as missing or deleted. Commits keep them unchanged. If you need one, bring it back with `git sparse-checkout add <path>`.',
    '[/SPARSE CHECKOUT]',
  ].join('\n');
}
