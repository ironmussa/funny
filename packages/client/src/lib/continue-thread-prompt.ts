/** The issue a new thread is started for, as the thread that opened it knows it. */
export interface ContinuedIssue {
  number: number;
  title: string;
  url: string;
}

/** Prompt prefill to work on one issue a thread opened, with the thread it came from. */
export function buildThreadIssuePrompt(issue: ContinuedIssue, threadUrl: string): string {
  return [
    `Fix GitHub issue #${issue.number}: ${issue.title}`,
    `URL: ${issue.url}`,
    '',
    `Found by this thread: ${threadUrl}`,
  ].join('\n');
}

/**
 * Prompt prefill to find out why an automation's run failed. `reason` is what
 * funny said, never the agent's own words, as in `buildContinueThreadPrompt`.
 */
export function buildFailedRunPrompt(
  automation: string,
  reason: string | undefined,
  url: string,
): string {
  return [
    `The run of the automation "${automation}" failed: find out why and fix it.`,
    ...(reason ? ['', 'What funny says about it:', reason] : []),
    '',
    `The run: ${url}`,
  ].join('\n');
}

/**
 * Prompt prefill to continue a read-only thread's work in one that can write:
 * the thread and the issues it opened, by link, never its conversation (it may
 * have read text nobody trusts).
 */
export function buildContinueThreadPrompt(
  thread: { title: string; url: string },
  issues: readonly { number: number; url: string }[],
): string {
  const lines = [`Continue the work of the thread "${thread.title}": ${thread.url}`];
  if (issues.length > 0) {
    lines.push('', 'Issues it opened:', ...issues.map(({ number, url }) => `- #${number} ${url}`));
  }
  // The user says what to do next.
  return `${lines.join('\n')}\n\n`;
}
