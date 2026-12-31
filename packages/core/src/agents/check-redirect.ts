/**
 * The redirect from a raw check command to `funny_run_checks`: Claude's
 * PreToolUse hook denies a Bash call whose WHOLE command is a check (`npx
 * vitest run src/a.test.ts`, `bunx tsc --noEmit`, `cd pkg && bun run lint`),
 * or one that is once its output readers (`… 2>&1 | tail -20`) and `$(ls …)`
 * file lists are dropped, and tells the
 * agent the equivalent tool call. A check inside a longer script runs
 * unchanged: the shell around it may matter. A command the project declares in
 * `.funny.json` `checks` is a check too, whatever tool it runs.
 */

import {
  classifyCheckCommand,
  matchDeclaredCheck,
  type DeclaredChecks,
} from '@funny/shared/checks';

export const CHECK_TOOL = 'mcp__funny__funny_run_checks';

const INTRO =
  `Run checks with ${CHECK_TOOL} instead of Bash: it shows live progress in ` +
  `the thread and returns a short summary.`;

/** What the project declares, and which `cd` stays in the thread's directory. */
export interface DeclaredContext {
  declared: DeclaredChecks;
  isHere: (dir: string) => boolean;
}

/** The deny reason for a command the project declares as a check, or null. */
function declaredRedirect(command: string, context: DeclaredContext): string | null {
  const match = matchDeclaredCheck(command, context.declared, { isHere: context.isHere });
  if (!match) return null;
  const call = JSON.stringify({ kind: match.kind, command: match.command });
  const tail = match.trimmed ? ' No need to trim its output: the summary is already short.' : '';
  return `${INTRO} This is the project's ${match.kind} command: call it with ${call}.${tail}`;
}

/** The deny reason for `command`, or null when it is not a plain check. */
export function checkRedirectReason(command: string, context?: DeclaredContext): string | null {
  const own = context ? declaredRedirect(command, context) : null;
  if (own) return own;
  const check = classifyCheckCommand(command);
  if (!check || (!check.plain && !check.simplified)) return null;
  const exact = check.simplified?.checkCommand ?? command;
  const tail = check.simplified
    ? ' No need to trim its output (the summary is already short) or to list ' +
      'files with $(ls …): globs work as they are.'
    : '';
  // After a `cd`, the command is the call: funny picks a tool for the
  // thread's directory, which in a monorepo is not the package's (the root
  // may run playwright where the package runs vitest). The same when the
  // project declares a command for the kind: without this one it would run that.
  if (check.cwd || context?.declared[check.kind]) {
    return `${INTRO} Call it with ${JSON.stringify({ kind: check.kind, command: exact })}.${tail}`;
  }
  const args = {
    kind: check.kind,
    scope: check.scope.length ? check.scope : undefined,
    filter: check.filter || undefined,
  };
  return (
    `${INTRO} Equivalent call (funny picks the project's command): ${JSON.stringify(args)}. To run ` +
    `this exact command, pass ${JSON.stringify({ kind: check.kind, command: exact })}.${tail}`
  );
}
