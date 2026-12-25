// Text from telemetry, made fit for an issue: this repository's issues are
// public, and a log line may name a person's folders, projects or accounts.
// What changes between two occurrences of one error goes too, so both read the
// same.

const MAX_CHARS = 300;

const URL_TEXT = /\b(?:https?|wss?):\/\/[^\s"'`)]+/g;
/** A path on somebody's disk; `packages/x/y.ts`, relative to the repository, is not one. */
const DISK_PATH = /(?:\b[A-Z]:\\|~\/|(?<![\w.<>/])\/[\w.@-]+\/)[^\s"'`),:]+/g;

const REPLACEMENTS: readonly [RegExp, string][] = [
  // The colors of a test's output.
  // oxlint-disable-next-line no-control-regex
  [/\u001b\[[\d;]*m/g, ''],
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>'],
  // An id or a key: a long word, or 7 or more hexadecimal digits, with a digit in it.
  [/(?<![\w-])(?=[\w-]*\d)[\w-]{16,}(?![\w-])/g, '<id>'],
  [/\b(?=[a-f\d-]*\d)[a-f\d]{7,}(?:-[a-f\d]+)*\b/g, '<id>'],
  // nanoid's, which may have no digit.
  [/(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{21}(?![\w-])/g, '<id>'],
  // An HTTP status says which error it is; any other number does not.
  [/(?<!HTTP )(?<![\w.])\d+(?:\.\d+)?/g, '<n>'],
];

/** The first line of `text`, without what is private or changes each time. */
export const publicText = (text: string) =>
  publicRoute(text.replace(URL_TEXT, '<url>').replace(DISK_PATH, '<path>'));

/** The same for a request's path, which looks like one on a disk. */
export function publicRoute(text: string): string {
  let line = text.trim();
  for (const [pattern, replacement] of REPLACEMENTS) line = line.replace(pattern, replacement);
  return (line.split('\n')[0] ?? '').trim().slice(0, MAX_CHARS);
}
