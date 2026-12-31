// Reads a step's output line by line and pulls out what the task-progress
// widget shows: error and warning counts, the issues themselves (file, line,
// message), sub-unit progress, and what the step reported last.
//
// Understands oxlint (`file:line:col: warning rule: message`, and its default
// `⚠ rule: message` then `╭─[file:line:col]`), eslint's stylish output (a file
// line, then `  12:5  error  message  rule`), tsc (`file(line,col): error TS…:
// message`, or `file:line:col - error TS…` with --pretty), mypy (`file:line:
// error: message`), ruff (`file:line:col: F401 message`, or `F401 message`
// then `--> file:line:col`), prettier --check (`[warn] file`), cargo
// (`error[E…]: message` then `--> file:line:col`), blood (`[check] rejected rule: message at
// file:line:col (expr 0)`), funny's typecheck baseline check (`Running bun check
// against 15 projects…`, then one line per project, then `  file: TS…: message` per new error) and the test runner
// (`▶ suite` / `✓ suite 1.2s` / `✗ suite`). Any other line only becomes the
// step's `current` line, and the last few are kept for a step that fails
// without reporting an issue of its own.

import type { TaskIssue } from '../task-progress.js';
import { cleanLine } from './text.js';

/** Output lines kept for a failed step that reported no issue. */
const TAIL_LINES = 8;
const CURRENT_MAX = 160;

export interface StepReport {
  errors: number;
  warnings: number;
  unitsDone?: number;
  unitsTotal?: number;
  current?: string;
  /** What the tool said it checked: files, lines of code, lint rules. */
  files?: number;
  lines?: number;
  rules?: number;
  tail: string[];
  /** The tool said it found nothing (`All checks passed!`, `Found 0 warnings…`). */
  clean?: boolean;
}

/** Feeds output lines; returns the report so far and the issues on this line. */
export type StepParser = (line: string) => { report: StepReport; issues: TaskIssue[] };

type Issue = Omit<TaskIssue, 'step'>;

/** What a line did to a headed issue waiting for its location: the issues it closed, and whether it was the location. */
interface HeadedFlush {
  issues: TaskIssue[];
  consumed: boolean;
}

const LOCATED = /^(.+?):(\d+):(\d+): (warning|error) (.+)$/;
const TSC = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+: .+)$/;
const TSC_PRETTY = /^(.+?):(\d+):(\d+) - (error|warning) (TS\d+: .+)$/;
const MYPY = /^(.+?\.pyi?):(\d+)(?::(\d+))?: (error|warning): (.+)$/;
const RUFF = /^(.+?\.pyi?):(\d+):(\d+): ([A-Z]+\d+ .+)$/;
/**
 * blood: `[check] rejected rule: message (definition) at file:line:col (expr 0)`. A `[load]` error
 * names the file where the definition goes, and one without a location ends at its message.
 */
const BLOOD = /^\[\w+\] rejected (\w+: .+)$/;
const BLOOD_AT = /^(.+) at (.+?\.blood):(\d+):(\d+)(?: \(expr \d+\))?$/;
const PRETTIER = /^\[warn\] (\S+\.\w+)$/;
/** funny's typecheck baseline check: `  file.ts: TS2769: message` (no line number). */
const TS_BASELINE = /^\s+(\S+\.[cm]?[jt]sx?): (TS\d+: .+)$/;
/** eslint stylish: a file on its own line, then indented `line:col  severity  message  rule`. */
const STYLISH_FILE = /^((?:[A-Za-z]:)?[/\\.]?[^\s:]+\.\w+)$/;
const STYLISH_ISSUE = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}(\S+))?$/;
/** Issues whose location comes on a later line: cargo, ruff's full output, oxlint's default. */
const CARGO_HEAD = /^(error|warning)(?:\[\w+\])?: (.+)$/;
const RUFF_HEAD = /^([A-Z]{1,4}\d{2,4}) (.+)$/;
const OXLINT_HEAD = /^\s*([⚠×!x])\s+(\S+\(\S+\): .+)$/;
const CARGO_AT = /^\s*--> (.+?):(\d+):(\d+)$/;
const OXLINT_AT = /^\s*╭─\[(.+?):(\d+):(\d+)\]$/;
/** What tools print when they found nothing to report. */
const CLEAN =
  /^(All checks passed!|Success: no issues found|ok: check$|All matched files use Prettier code style!|Found 0 warnings and 0 errors\.?|Checked \d+ files? in .+\. No fixes (?:applied|needed)\.?)/;
/** cargo's and blood's own summaries, not issues. */
const CARGO_SUMMARY =
  /^(error: (could not compile|aborting due to|\d+ definition\(s\) refused$)|warning: .+ generated \d+ warnings?)/;
/** oxlint's `Finished in 26ms on 812 files with 96 rules using 20 threads.` */
const OXLINT_DONE = /^Finished in \S+ on (\d+) files? with (\d+) rules/;
/** `tsc --diagnostics`: `Files: 1238`, `Lines: 498796` (or `Lines of Library: …`), timings. */
const TSC_FILES = /^Files:\s+(\d+)$/;
const TSC_LINES = /^Lines(?: of \w+)?:\s+(\d+)$/;
const TSC_DIAGNOSTIC = /^[A-Z][\w/ ]+:\s+[\d.]+[sK]?$/;
/** mypy's `… no issues found in 42 source files` / `(checked 42 source files)`; biome's `Checked 12 files in 3ms.` */
const CHECKED_FILES = /(?:found in|\(checked|^Checked) (\d+) (?:source )?files?\b/;
const PROJECTS = /^Running bun check against (\d+) projects/;
const PROJECT_DONE = /^\s+(\S+)… \d+ error\(s\)$/;
const SUITE_START = /^▶ (.+)$/;
/** The test runner's `✓ suite 12.3s`; checks' own `✓ message` lines have no time. */
const SUITE_END = /^[✓✗] (\S+) [\d.]+s$/;

/** The patterns capture only `error` or `warning`, so this maps them one to one. */
const severityOf = (captured: string): Issue['severity'] =>
  captured === 'warning' ? 'warning' : 'error';

const located = (m: RegExpExecArray, at = 1): Issue => ({
  severity: severityOf(m[at + 3]),
  file: m[at],
  line: Number(m[at + 1]),
  column: Number(m[at + 2]),
  message: m[at + 4],
});

/** The issue on a line of `blood check`, or null. */
function bloodIssue(line: string): Issue | null {
  const rejected = BLOOD.exec(line);
  if (!rejected) return null;
  const at = BLOOD_AT.exec(rejected[1]);
  if (!at) return { severity: 'error', message: rejected[1] };
  const [, message, file, row, column] = at;
  const repeated = ` (${file})`;
  return {
    severity: 'error',
    file,
    line: Number(row),
    column: Number(column),
    message: message.endsWith(repeated) ? message.slice(0, -repeated.length) : message,
  };
}

/** The issue on a self-contained line (oxlint, tsc, mypy, ruff, blood, prettier), or null. */
function lineIssue(line: string): Issue | null {
  const m = LOCATED.exec(line) ?? TSC.exec(line) ?? TSC_PRETTY.exec(line);
  if (m) return located(m);
  const mypy = MYPY.exec(line);
  if (mypy) {
    return {
      severity: severityOf(mypy[4]),
      file: mypy[1],
      line: Number(mypy[2]),
      column: mypy[3] ? Number(mypy[3]) : undefined,
      message: mypy[5],
    };
  }
  const ruff = RUFF.exec(line);
  if (ruff) {
    return {
      severity: 'error',
      file: ruff[1],
      line: Number(ruff[2]),
      column: Number(ruff[3]),
      message: ruff[4],
    };
  }
  const blood = bloodIssue(line);
  if (blood) return blood;
  const baseline = TS_BASELINE.exec(line);
  if (baseline) return { severity: 'error', file: baseline[1], message: baseline[2] };
  const prettier = PRETTIER.exec(line);
  return prettier ? { severity: 'warning', file: prettier[1], message: 'not formatted' } : null;
}

/** An issue whose location is on a later line, or null. */
function headIssue(line: string): Issue | null {
  if (CARGO_SUMMARY.test(line)) return null;
  const cargo = CARGO_HEAD.exec(line);
  if (cargo) return { severity: severityOf(cargo[1]), message: cargo[2] };
  const oxlint = OXLINT_HEAD.exec(line);
  if (oxlint) return { severity: oxlint[1] === '⚠' ? 'warning' : 'error', message: oxlint[2] };
  const ruff = RUFF_HEAD.exec(line);
  return ruff ? { severity: 'error', message: line } : null;
}

/** Progress lines: typecheck projects, test suites. True when the line was one. */
function progressLine(report: StepReport, line: string): boolean {
  const total = PROJECTS.exec(line);
  if (total) {
    report.unitsTotal = Number(total[1]);
    report.unitsDone = 0;
    return true;
  }
  const done = PROJECT_DONE.exec(line) ?? SUITE_END.exec(line);
  if (done) {
    report.unitsDone = (report.unitsDone ?? 0) + 1;
    report.current = done[1];
    if (line.startsWith('✗')) report.errors++;
    return true;
  }
  const start = SUITE_START.exec(line);
  if (start) report.current = start[1];
  return Boolean(start);
}

/**
 * What the tool says it checked. True when the line is only that (tsc's
 * diagnostics), so it is not remembered as the step's current line.
 */
function statsLine(report: StepReport, line: string): boolean {
  const oxlint = OXLINT_DONE.exec(line);
  if (oxlint) {
    report.files = Number(oxlint[1]);
    report.rules = Number(oxlint[2]);
    return false;
  }
  const checked = CHECKED_FILES.exec(line);
  if (checked) {
    report.files = Number(checked[1]);
    return false;
  }
  // `tsc -b --diagnostics` prints one block per project: they add up.
  const files = TSC_FILES.exec(line);
  if (files) {
    report.files = (report.files ?? 0) + Number(files[1]);
    return true;
  }
  const lines = TSC_LINES.exec(line);
  if (lines) {
    report.lines = (report.lines ?? 0) + Number(lines[1]);
    return true;
  }
  return report.files !== undefined && TSC_DIAGNOSTIC.test(line);
}

export function createStepParser(step: string): StepParser {
  const report: StepReport = { errors: 0, warnings: 0, tail: [] };
  // A cargo / ruff / oxlint issue waits for its location line, a few lines on.
  let headed: { issue: Issue; linesLeft: number } | null = null;
  // The file eslint's stylish output is listing issues for.
  let stylishFile: string | null = null;

  const record = (issue: Issue): TaskIssue[] => {
    if (issue.severity === 'error') report.errors++;
    else report.warnings++;
    return [{ step, ...issue }];
  };

  // An issue's location comes on one of the next lines (cargo and ruff right
  // after it, oxlint after a blank line): `consumed` tells whether `line` was it.
  const flushHeaded = (line: string): HeadedFlush => {
    if (!headed) return { issues: [], consumed: false };
    const at = CARGO_AT.exec(line) ?? OXLINT_AT.exec(line);
    if (at) {
      const { issue } = headed;
      headed = null;
      return {
        issues: record({ ...issue, file: at[1], line: Number(at[2]), column: Number(at[3]) }),
        consumed: true,
      };
    }
    if (--headed.linesLeft > 0 && !line.trim()) return { issues: [], consumed: false };
    const { issue } = headed;
    headed = null;
    return { issues: record(issue), consumed: false };
  };

  const stylish = (line: string): TaskIssue[] | null => {
    const file = STYLISH_FILE.exec(line);
    if (file) {
      stylishFile = file[1];
      return null;
    }
    const m = stylishFile ? STYLISH_ISSUE.exec(line) : null;
    if (!m) return null;
    const message = m[5] ? `${m[4]} (${m[5]})` : m[4];
    const severity = severityOf(m[3]);
    return record({
      severity,
      file: stylishFile!,
      line: Number(m[1]),
      column: Number(m[2]),
      message,
    });
  };

  /** The issues a line reports itself, or starts (held until its location). */
  const issuesOf = (line: string): TaskIssue[] => {
    const issue = lineIssue(line);
    if (issue) return record(issue);
    const fromStylish = stylish(line);
    if (fromStylish) return fromStylish;
    const head = headIssue(line);
    if (head) headed = { issue: head, linesLeft: 3 };
    return [];
  };

  const remember = (line: string) => {
    const text = line.trim();
    if (CLEAN.test(text)) report.clean = true;
    if (!text) return;
    report.current = text.slice(0, CURRENT_MAX);
    report.tail = [...report.tail, report.current].slice(-TAIL_LINES);
  };

  const readLine = (line: string): TaskIssue[] => {
    if (progressLine(report, line)) return [];
    if (statsLine(report, line.trim())) return [];
    remember(line);
    return issuesOf(line);
  };

  return (raw) => {
    const line = cleanLine(raw);
    const { issues, consumed } = flushHeaded(line);
    if (!consumed) issues.push(...readLine(line));
    return { report: { ...report }, issues };
  };
}
