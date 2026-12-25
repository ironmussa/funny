/**
 * What a `funny_run_checks` result says, read from its summary text: its
 * progress file, the kind it ran and the command. Pure, shared by the check
 * card and the background job card.
 */

const PROGRESS_PATH = /^progressPath: (\S+)$/m;
const COMMAND_LINE = /^\$ (.+?) {2}\(in (.+)\)$/m;
const KINDS = new Set(['test', 'typecheck', 'lint', 'format', 'build', 'verify']);

interface CheckResult {
  path: string | null;
  kind: string | null;
  command: string | null;
  cwd: string | null;
  /** The run ended without passing; null when it passed or the text does not say. */
  problem: 'failed' | 'cancelled' | null;
}

const RESULT_KIND = /^(\w+) (PASSED|FAILED|TIMED OUT|CANCELLED)\b/;

/** How a run that did not pass is named in the card; a timeout is a failure. */
const PROBLEMS = new Map<string | null, CheckResult['problem']>([
  ['FAILED', 'failed'],
  ['TIMED OUT', 'failed'],
  ['CANCELLED', 'cancelled'],
]);

/** Group `index` of the first match of `pattern` in `text`, or null. */
const capture = (pattern: RegExp, text: string, index = 1): string | null =>
  pattern.exec(text)?.[index] ?? null;

/** What the result says: its progress file, the kind it ran (`test FAILED …`) and the command (`$ … (in cwd)`). */
export function readCheckResult(text: string): CheckResult {
  const kind = capture(RESULT_KIND, text);
  return {
    path: capture(PROGRESS_PATH, text),
    kind: kind && KINDS.has(kind) ? kind : null,
    command: capture(COMMAND_LINE, text, 1),
    cwd: capture(COMMAND_LINE, text, 2),
    problem: PROBLEMS.get(capture(RESULT_KIND, text, 2)) ?? null,
  };
}

/**
 * Whether `text` is a check run's summary (`build PASSED (…)` … `progressPath:
 * …`): what a background `funny_run_checks` job prints, and nothing else.
 */
export function isCheckSummary(text: string): boolean {
  const result = readCheckResult(text);
  return Boolean(result.kind && result.path);
}
