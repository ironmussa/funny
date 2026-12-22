/**
 * Saved permission rules for shell commands: the pattern an "always allow"
 * keeps, and whether a later command is covered by it. A prefix only covers a
 * simple command (one program and its arguments): `git` covers `git status`,
 * not `git status; rm -rf x`, whose second command nobody approved.
 *
 * Browser-safe: no node import.
 */

/** Programs that run the command given as their arguments: a prefix would allow anything. */
const LAUNCHERS: ReadonlySet<string> = new Set([
  ...['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'eval', 'exec', 'source', '.', 'command'],
  ...['builtin', 'env', 'sudo', 'doas', 'su', 'xargs', 'nohup', 'setsid', 'time', 'timeout'],
  ...['nice', 'ionice', 'stdbuf', 'watch', 'ssh'],
]);

/** A redirection that writes no file: `2>&1`, `>/dev/null`, `2> /dev/null`. */
const HARMLESS_REDIRECT = /(?:[12]?>&[12]|[12&]?>{1,2}[ \t]?\/dev\/null)(?=\s|$)/y;

/** Characters that start another command, a redirection or a substitution outside quotes. */
const OPERATORS = new Set([';', '&', '|', '<', '>', '(', ')', '`', '\n', '\r']);

/** The index after the harmless redirection that starts at `at`, or -1. */
function afterHarmlessRedirect(command: string, at: number): number {
  if (at > 0 && !/\s/.test(command[at - 1])) return -1;
  HARMLESS_REDIRECT.lastIndex = at;
  return HARMLESS_REDIRECT.test(command) ? HARMLESS_REDIRECT.lastIndex : -1;
}

/** The index of the quote that closes the string opened at `at`, or -1 when it substitutes or never ends. */
function closingQuote(command: string, at: number): number {
  const quote = command[at];
  for (let i = at + 1; i < command.length; i++) {
    const char = command[i];
    if (char === quote) return i;
    if (quote === "'") continue;
    if (char === '\\') i++;
    else if (char === '`' || (char === '$' && command[i + 1] === '(')) return -1;
  }
  return -1;
}

/** The index after the word character, quoted string or escape at `at`, or -1 where another command could start. */
function afterArgumentPart(command: string, at: number): number {
  const char = command[at];
  if (OPERATORS.has(char)) return -1;
  // `$(…)` substitutes, and `$'…'` quotes by rules of its own.
  if (char === '$' && /[('"]/.test(command[at + 1] ?? '')) return -1;
  if (char === '\\') return at + 2;
  if (char !== '"' && char !== "'") return at + 1;
  const close = closingQuote(command, at);
  return close === -1 ? -1 : close + 1;
}

/** True for one program with its arguments: no second command, file redirection or substitution. */
export function isSimpleCommand(command: string): boolean {
  let i = 0;
  while (i < command.length) {
    const next = afterHarmlessRedirect(command, i);
    i = next === -1 ? afterArgumentPart(command, i) : next;
    if (i === -1) return false;
  }
  return true;
}

/** Whether `word` can stand for every command that starts with it. */
function isPlainProgram(word: string): boolean {
  const name = word.slice(word.lastIndexOf('/') + 1);
  return !word.includes('=') && !LAUNCHERS.has(name) && !/['"\\$*?[\]{}]/.test(word);
}

/**
 * The pattern an "always allow" of `command` saves: its program when the
 * command is simple, else the whole command, which then covers itself only.
 */
export function bashRulePattern(command: string | null | undefined): string | null {
  const trimmed = command?.trim();
  if (!trimmed) return null;
  const program = trimmed.split(/\s+/, 1)[0];
  return isSimpleCommand(trimmed) && isPlainProgram(program) ? program : trimmed;
}

/** Whether an allow rule saved with `pattern` covers `command`. */
export function bashRuleAllows(pattern: string, command: string): boolean {
  const wanted = pattern.trim();
  const asked = command.trim();
  if (asked === wanted) return true;
  if (!wanted || !isSimpleCommand(asked) || !isSimpleCommand(wanted)) return false;
  if (!isPlainProgram(wanted.split(/\s+/, 1)[0])) return false;
  return asked.startsWith(wanted) && /\s/.test(asked[wanted.length]);
}
