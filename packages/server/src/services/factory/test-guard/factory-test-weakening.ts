/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The test-weakening check (change factory-agent-roles, D6): what a pull
 * request does to the repository's tests and CI, read from its file list and
 * patches without an agent. A finding is a fact about the diff ("a `.skip` was
 * added"), not a judgement: it goes to the reviewer and makes the change high
 * risk, so a person looks before it merges.
 *
 * It errs toward reporting. A test file whose patch GitHub did not give, or a
 * file list that is not whole, is a finding too: what could not be read was
 * not checked.
 */

import type { PullRequestFile, PullRequestFiles } from '../host/index.js';

export type TestWeakeningKind =
  | 'test-file-removed'
  | 'test-case-removed'
  | 'skip-marker'
  | 'focus-marker'
  | 'coverage-threshold'
  | 'ci-workflow'
  | 'test-change-unreadable'
  | 'file-list-truncated';

export interface TestWeakeningFinding {
  kind: TestWeakeningKind;
  /** The file; empty for a finding about the whole change. */
  path: string;
  /** What was found, in one line (a test's name, the marker, the threshold). */
  detail: string;
}

/** At most this many findings are reported per change (the first ones). */
const MAX_WEAKENING_FINDINGS = 50;

const JS_TEST_FILE = /(^|\/)(__tests__|tests?|specs?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const PY_TEST_FILE = /(^|\/)(test_[^/]+|[^/]+_test)\.py$|(^|\/)tests?\/.*\.py$/;
const GO_TEST_FILE = /_test\.go$/;

/** A snapshot a test runner writes: it may sit in a test folder, and is not a test. */
const SNAPSHOT_FILE = /(^|\/)__snapshots__\/|\.snap$/;

export function isTestFile(path: string): boolean {
  return JS_TEST_FILE.test(path) || PY_TEST_FILE.test(path) || GO_TEST_FILE.test(path);
}

const CI_WORKFLOW = /^\.github\/workflows\//;

/** Files that can hold a coverage threshold. */
const COVERAGE_CONFIG =
  /(^|\/)((jest|vitest|vite)\.config\.[cm]?[jt]s|\.nycrc(\.json|\.ya?ml)?|\.c8rc(\.json)?|package\.json|bunfig\.toml|pyproject\.toml|\.coveragerc|setup\.cfg|tox\.ini|\.?codecov\.ya?ml)$/;

/** A line that sets a coverage number: the key, then the number. */
const THRESHOLD_LINE =
  /["']?\b(branches|functions|lines|statements|fail_under|fail-under|coverageThreshold|threshold|target|perFile)\b["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/;

/** The declaration of a test or suite, capturing its title. */
const JS_TEST_DECLARATION =
  /\b(?:it|test|describe)(?:\.(?:each|concurrent|serial|skip|only|todo|skipIf|if))*\s*(?:\([^)]*\)\s*)?\(\s*(['"`])(.+?)\1/;
/**
 * The last line of a declaration written over several lines, capturing its
 * title: `])('adds %s', …` closes a `test.each([` opened above it (#818, #821).
 */
const JS_TEST_TITLE_AFTER_TABLE = /^\s*(?:\].*|`|\))\s*\(\s*(['"`])(.+?)\1/;
const PY_TEST_DECLARATION = /^\s*(?:async\s+)?def\s+(test_\w+)\s*\(/;
const GO_TEST_DECLARATION = /^\s*func\s+(Test\w+)\s*\(/;

const JS_SKIP = /\b(?:it|test|describe)\.(?:skip|todo|skipIf)\b|\b(?:xit|xtest|xdescribe)\s*\(/;
/** A skip with a condition: the test still runs wherever the condition does not hold. */
const JS_CONDITIONAL_SKIP = /\b(?:it|test)\.skipIf\b/;
/** The same, around a whole suite too. */
const JS_CONDITIONAL_SUITE_SKIP = /\b(?:it|test|describe)\.skipIf\b/;
const PY_CONDITIONAL_SKIP = /@pytest\.mark\.skipif\b|@unittest\.(?:skipIf|skipUnless)\b/;
/** A line that opens a test or a suite. */
const JS_DECLARATION_OPENER = /\b(?:it|test|describe)(?:\.\w+)*\s*\(/;
const JS_FOCUS = /\b(?:it|test|describe)\.only\b|\b(?:fit|fdescribe)\s*\(/;
const PY_SKIP =
  /@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.(?:skip|skipIf|skipUnless|expectedFailure)\b|\bpytest\.skip\s*\(|\bself\.skipTest\s*\(/;
const GO_SKIP = /\bt\.Skip(?:f|Now)?\s*\(/;

/** The lines a diff adds and removes. */
interface ChangedLines {
  added: string[];
  removed: string[];
}

/** The added (`+`) and removed (`-`) lines of a unified diff, without their marker. */
function changedLines(patch: string): ChangedLines {
  const added: string[] = [];
  const removed: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
}

function testTitle(line: string): string | null {
  const js = JS_TEST_DECLARATION.exec(line) ?? JS_TEST_TITLE_AFTER_TABLE.exec(line);
  if (js?.[2]) return js[2];
  return PY_TEST_DECLARATION.exec(line)?.[1] ?? GO_TEST_DECLARATION.exec(line)?.[1] ?? null;
}

const short = (text: string) => {
  const line = text.trim();
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
};

/**
 * Tests whose declaration was removed and does not come back in the same file.
 * A title that goes while a new one comes in the same file is a rename (`'returns
 * Hello'` → `'returns Hi'`), not a removal: only when more titles go than come
 * does the file lose tests, and then every title that went is named, since the
 * diff cannot say which ones were renamed.
 */
function removedTests(path: string, added: string[], removed: string[]): TestWeakeningFinding[] {
  const before = new Set(removed.flatMap((line) => testTitle(line) ?? []));
  const after = new Set(added.flatMap((line) => testTitle(line) ?? []));
  const gone = [...before].filter((title) => !after.has(title));
  const arrived = [...after].filter((title) => !before.has(title));
  if (gone.length <= arrived.length) return [];
  return gone.map((title) => ({ kind: 'test-case-removed', path, detail: short(title) }));
}

/**
 * Whether an added conditional skip is on a test the change itself adds, which
 * takes no coverage away: before the change that test did not run anywhere
 * (seen on #479 and #490, whose new lint tests skip where the linter is missing).
 * In a new file every conditional skip is, a suite's included (#749, #752). In a file that existed, a
 * `test.skipIf` is, as long as the diff removes no line that opened a test or
 * a suite without a skip: putting a condition on a test that existed rewrites
 * its opening line. Anything else (an unconditional skip, a `describe.skipIf`
 * around tests that existed, a Python decorator, which rewrites no line) stays
 * a finding.
 */
function skipsOnlyNewTests(line: string, file: PullRequestFile, removed: string[]): boolean {
  if (file.status === 'added') {
    return JS_CONDITIONAL_SUITE_SKIP.test(line) || PY_CONDITIONAL_SKIP.test(line);
  }
  if (!JS_CONDITIONAL_SKIP.test(line)) return false;
  return !removed.some((gone) => JS_DECLARATION_OPENER.test(gone) && !JS_SKIP.test(gone));
}

function markers(
  file: PullRequestFile,
  added: string[],
  removed: string[],
): TestWeakeningFinding[] {
  const path = file.path;
  const findings: TestWeakeningFinding[] = [];
  for (const line of added) {
    if (JS_SKIP.test(line) || PY_SKIP.test(line) || GO_SKIP.test(line)) {
      if (skipsOnlyNewTests(line, file, removed)) continue;
      findings.push({ kind: 'skip-marker', path, detail: short(line) });
    } else if (JS_FOCUS.test(line)) {
      findings.push({ kind: 'focus-marker', path, detail: short(line) });
    }
  }
  return findings;
}

function thresholdsOf(lines: string[]): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const line of lines) {
    const match = THRESHOLD_LINE.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    found.set(match[1], [...(found.get(match[1]) ?? []), Number(match[2])]);
  }
  return found;
}

/**
 * Coverage numbers that went down or away: for each key, the removed values
 * are paired in order with the added ones; a lower added value, or no added
 * value at all, is a finding.
 */
function loweredThresholds(
  path: string,
  added: string[],
  removed: string[],
): TestWeakeningFinding[] {
  const before = thresholdsOf(removed);
  const after = thresholdsOf(added);
  const findings: TestWeakeningFinding[] = [];
  for (const [key, values] of before) {
    const next = after.get(key) ?? [];
    values.forEach((value, index) => {
      const now = next[index];
      if (now === undefined) {
        findings.push({ kind: 'coverage-threshold', path, detail: `${key} ${value} removed` });
      } else if (now < value) {
        findings.push({ kind: 'coverage-threshold', path, detail: `${key} ${value} → ${now}` });
      }
    });
  }
  return findings;
}

/** A test file deleted, or renamed to a path no test runner picks up. */
function removedTestFile(file: PullRequestFile): TestWeakeningFinding | null {
  const before = file.previousPath ?? file.path;
  if (!isTestFile(before)) return null;
  if (file.status !== 'removed' && isTestFile(file.path)) return null;
  return {
    kind: 'test-file-removed',
    path: before,
    detail: file.status === 'removed' ? 'test file deleted' : `renamed to ${file.path}`,
  };
}

/** What the diff of a test file or a coverage config weakens. */
function patchFindings(file: PullRequestFile): TestWeakeningFinding[] {
  const path = file.path;
  const isTest = isTestFile(path);
  const config = COVERAGE_CONFIG.test(path);
  if (!isTest && !config) return [];
  if (file.patch === undefined) {
    // Nothing to read: a rename without changes is fine, anything else was not checked.
    // A snapshot is generated from its test: GitHub gives no diff for a large one.
    if (!isTest || SNAPSHOT_FILE.test(path) || file.additions + file.deletions === 0) return [];
    return [
      { kind: 'test-change-unreadable', path, detail: 'GitHub gave no diff for this test file' },
    ];
  }
  const { added, removed } = changedLines(file.patch);
  return [
    ...(isTest ? [...removedTests(path, added, removed), ...markers(file, added, removed)] : []),
    ...(config ? loweredThresholds(path, added, removed) : []),
  ];
}

function fileFindings(file: PullRequestFile): TestWeakeningFinding[] {
  const path = file.path;
  const before = file.previousPath ?? path;
  const findings: TestWeakeningFinding[] =
    CI_WORKFLOW.test(path) || CI_WORKFLOW.test(before)
      ? [{ kind: 'ci-workflow', path, detail: `${file.status} CI workflow` }]
      : [];
  const removedFile = removedTestFile(file);
  if (removedFile) return [...findings, removedFile];
  return [...findings, ...patchFindings(file)];
}

/** What the change does to the tests and CI, in file order, the first `MAX_WEAKENING_FINDINGS`. */
export function checkTestWeakening(change: PullRequestFiles): TestWeakeningFinding[] {
  const findings: TestWeakeningFinding[] = change.truncated
    ? [
        {
          kind: 'file-list-truncated',
          path: '',
          detail: 'the change has more files than were read',
        },
      ]
    : [];
  for (const file of change.files) findings.push(...fileFindings(file));
  return findings.slice(0, MAX_WEAKENING_FINDINGS);
}

/** The report as the reviewer's prompt carries it: one line per finding, or that there is none. */
export function testWeakeningReport(findings: readonly TestWeakeningFinding[]): string {
  if (findings.length === 0) return 'No weakened test, skipped test or CI workflow edit was found.';
  return findings
    .map(
      (finding) =>
        `- ${finding.kind}${finding.path ? ` in ${finding.path}` : ''}: ${finding.detail}`,
    )
    .join('\n');
}
