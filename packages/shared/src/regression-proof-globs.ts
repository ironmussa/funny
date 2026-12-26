/**
 * The globs of a flow's `regression_proof` step, matched the same way by the
 * runner (which tests it runs, what it copies onto the base commit) and by the
 * server (which files of a pull request are tests: openspec
 * factory-change-kinds). Browser-safe.
 */

const DEFAULT_SUPPORT_GLOBS = [
  '**/__fixtures__/**',
  '**/fixtures/**',
  '**/__snapshots__/**',
  '**/__mocks__/**',
  '**/test-utils/**',
  '**/testing/**',
];

/** The support globs a proof uses: the flow's, or the usual ones when it names none. */
export const proofSupportGlobs = (configured: readonly string[] | undefined): readonly string[] =>
  configured && configured.length > 0 ? configured : DEFAULT_SUPPORT_GLOBS;

/**
 * Whether `file` matches the glob `pattern`: `**` spans directories (`**\/`
 * also matches none, so `**\/*.test.ts` matches a root file), `*` stays inside
 * one, `?` is one character.
 */
export function matchesGlob(file: string, pattern: string): boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`).test(file);
}

/**
 * Whether `file` matches a glob list: a `!` pattern excludes what it matches,
 * so the file must match a plain pattern and no `!` one. A list of `!`
 * patterns only matches nothing.
 */
export function matchesGlobList(file: string, patterns: readonly string[]): boolean {
  let included = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matchesGlob(file, pattern.slice(1))) return false;
    } else if (!included && matchesGlob(file, pattern)) {
      included = true;
    }
  }
  return included;
}
