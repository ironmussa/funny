/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * The description of a lane's finish pull request (openspec factory-lanes,
 * D8): a reviewer reads it to merge many fixes at once, so it says, fix by
 * fix, what proved each one, in the sections of the factory's pull request
 * template (Summary, Evidence, Merge Danger).
 *
 * The server writes it when the pull request opens, from what it knows: the
 * issues the lane merged and the evidence section of each one's pull request,
 * whether each pick carries its lane commit unchanged, and the files the
 * finish changes. Two parts come later, on the watcher's tick, and replace a
 * marked block of the body:
 *
 * - `ci`: the checks of the pull request's head, once every one of them ended.
 * - `analysis`: a read-only agent reads the diff and writes the Summary tree
 *   and the Merge Danger (door, blast radius, risks by area). Without an
 *   agent, or when it gives no usable answer, the server's text stays.
 *
 * The blocks are HTML comments around their text (`<!-- funny:ci … -->` …
 * `<!-- /funny:ci -->`), and their attributes hold the follow-up's state: the
 * body is that state, so a person who removes a block (or rewrites the body)
 * takes that part over, and the factory leaves it alone.
 */
import { and, asc, eq } from 'drizzle-orm';
import type { Result } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { factoryRuns } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import {
  prNumberOf,
  type FactoryLaneReportReads,
  type LaneChangedFile,
  type LaneCheckRun,
} from '../github/index.js';
import { stepEachActiveLane } from './factory-lane-each.js';
import type { FactoryLanesRepository, FactoryLaneView } from './factory-lanes.js';

/** The longest evidence quoted for one fix; the rest is read on its pull request. */
const EVIDENCE_LIMIT = 1500;

/** How long the analysis agent may take before the server's text stays. */
const ANALYSIS_LIMIT_MS = 60 * 60 * 1000;

/** A thread's end. A runner interruption is not one: the runner resumes it, within the agent's time limit. */
const ENDED_THREAD: ReadonlySet<string> = new Set(['completed', 'failed', 'stopped']);

// ── Marked blocks ──────────────────────────────────────────────

type BlockName = 'summary' | 'ci' | 'review' | 'danger' | 'analysis';
type Attrs = Record<string, string>;

const attrText = (attrs: Attrs) =>
  Object.entries(attrs)
    .map(([key, value]) => ` ${key}=${value}`)
    .join('');

/** A block of the body the factory may replace later. */
function block(name: BlockName, attrs: Attrs, content: string): string {
  return `<!-- funny:${name}${attrText(attrs)} -->\n${content}\n<!-- /funny:${name} -->`;
}

const blockPattern = (name: BlockName) =>
  new RegExp(
    `<!-- funny:${name}((?: [\\w-]+=[^\\s]+)*) -->\\n([\\s\\S]*?)\\n?<!-- /funny:${name} -->`,
  );

/** A block's attributes and text, or null when the body has none (a person took it over). */
export function readBlock(body: string, name: BlockName): { attrs: Attrs; content: string } | null {
  const match = blockPattern(name).exec(body);
  if (!match) return null;
  const attrs: Attrs = {};
  for (const pair of (match[1] ?? '').trim().split(/\s+/).filter(Boolean)) {
    const at = pair.indexOf('=');
    if (at > 0) attrs[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return { attrs, content: match[2] ?? '' };
}

/** The body with block `name` replaced; unchanged when it has no such block. */
function replaceBlock(body: string, name: BlockName, attrs: Attrs, content: string): string {
  const pattern = blockPattern(name);
  // A function replacement: `$` in the content is text, not a group reference.
  return pattern.test(body) ? body.replace(pattern, () => block(name, attrs, content)) : body;
}

// ── Evidence of one fix ────────────────────────────────────────

/** Headings under which a pull request says how its fix was proved. */
const EVIDENCE_HEADING =
  /^(?:#{2,4}\s*|\*\*)\s*(evidence|evidencia|how it was tested|c[oó]mo se prob[oó]|testing|tests?|verification|verificaci[oó]n|pruebas?)(?!\p{L})/iu;

const headingLevel = (line: string): number | null => {
  const hashes = /^(#{1,6})\s/.exec(line);
  if (hashes) return hashes[1]!.length;
  return /^\*\*[^*]+\*\*:?\s*$/.test(line.trim()) ? 7 : null;
};

/**
 * The section of a pull request body that says how its fix was proved
 * (`## Evidence` in the factory's template, `How it was tested` before it),
 * without its heading; null when the body has none.
 */
export function extractEvidence(body: string): string | null {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => EVIDENCE_HEADING.test(line.trim()));
  if (start < 0) return null;
  const level = headingLevel(lines[start]!.trim()) ?? 2;
  const section: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const next = headingLevel(line.trim());
    // Under a bold heading any heading ends it; under `## Evidence`, one of its level or above.
    if (next !== null && (level === 7 || next <= level)) break;
    section.push(line);
  }
  const text = section.join('\n').trim();
  return text || null;
}

// ── What the description is made of ────────────────────────────

/** One issue the lane merged, with what its own pull request says proved it. */
export interface FinishFix {
  issueNumber: number;
  issueTitle: string | null;
  prNumber: number | null;
  /** Its pull request's evidence section; null when it has none or could not be read. */
  evidence: string | null;
}

/** How the picks of the finish branch compare with the lane's commits. */
export type FinishPicks =
  | { kind: 'from-lane' }
  | {
      kind: 'picked';
      total: number;
      /** Picks whose change is not the lane commit's (an agent settled a conflict). */
      changed: Array<{ sha: string; carries: string; title: string }>;
      /** Picks that could not be compared. */
      unread: number;
    };

/** What the finish's description is written from. */
export interface FinishReportInput {
  lane: { name: string; branch: string };
  /** The branch the pull request merges into. */
  into: string;
  /** The branch the pull request comes from. */
  head: string;
  /** The note on the lane's base `into` lacks (the carried commits), as lines. */
  carriedNote: string[];
  fixes: FinishFix[];
  picks: FinishPicks;
  files: LaneChangedFile[] | null;
}

/** An area of the repository: its first two path segments (`apps/frontend`). */
const areaOf = (path: string) => path.split('/').slice(0, 2).join('/');

/** The changed files grouped by area, largest first. */
function areasOf(
  files: LaneChangedFile[],
): Array<{ area: string; files: number; additions: number; deletions: number }> {
  const areas = new Map<string, { files: number; additions: number; deletions: number }>();
  for (const file of files) {
    const area = areas.get(areaOf(file.path)) ?? { files: 0, additions: 0, deletions: 0 };
    area.files += 1;
    area.additions += file.additions;
    area.deletions += file.deletions;
    areas.set(areaOf(file.path), area);
  }
  return [...areas.entries()]
    .map(([area, totals]) => ({ area, ...totals }))
    .sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
}

const quote = (text: string) =>
  text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');

function evidenceOf(fix: FinishFix): string {
  const title = `#### #${fix.issueNumber}${fix.issueTitle ? ` ${fix.issueTitle}` : ''}`;
  const pr = fix.prNumber !== null ? `#${fix.prNumber}` : 'its pull request';
  if (!fix.evidence) {
    return `${title}\n\n**No evidence section in ${pr}**: read it before merging.`;
  }
  const text =
    fix.evidence.length > EVIDENCE_LIMIT
      ? `${fix.evidence.slice(0, EVIDENCE_LIMIT).trimEnd()}\n\n… (continued in ${pr})`
      : fix.evidence;
  return `${title}\n\nProved in ${pr}:\n\n${quote(text)}`;
}

function picksText(picks: FinishPicks): string {
  if (picks.kind === 'from-lane') {
    return "**Picks:** none: this pull request comes from the lane's branch itself, with the commits each fix's pull request merged.";
  }
  const same = picks.total - picks.changed.length - picks.unread;
  const lines = [
    `**Picks:** ${same} of ${picks.total} commit(s) carry their lane commit unchanged.`,
  ];
  for (const pick of picks.changed) {
    lines.push(
      `- \`${pick.sha.slice(0, 9)}\` ${pick.title}: **changed** while a conflict was settled (compare with the lane's \`${pick.carries.slice(0, 9)}\`).`,
    );
  }
  if (picks.unread > 0) lines.push(`- ${picks.unread} could not be compared on GitHub.`);
  return lines.join('\n');
}

function areasText(files: LaneChangedFile[] | null): string {
  if (!files) return 'The files this pull request changes could not be read.';
  if (files.length === 0) return 'This pull request changes no file.';
  return [
    'Areas this pull request changes:',
    ...areasOf(files).map(
      (area) => `- \`${area.area}\`: ${area.files} file(s), +${area.additions} −${area.deletions}`,
    ),
  ].join('\n');
}

const PENDING_CI =
  '_Waiting for the checks of this pull request: the factory writes them here when they end._';
const PENDING_REVIEW =
  "_The factory's review of the lane as a whole (does it do what its issues ask, and does it follow the repository's standards) is written here when it ends._";
const PENDING_DANGER =
  "**Door:** not assessed yet.\n\n**Blast Radius:** not assessed yet.\n\n_The factory's analysis reads the diff and writes them here._";

/** The finish pull request's body, as it opens. */
export function renderFinishBody(input: FinishReportInput): string {
  const { lane, into } = input;
  const issues = input.fixes.map(
    (fix) =>
      `- #${fix.issueNumber}${fix.issueTitle ? ` ${fix.issueTitle}` : ''}${fix.prNumber !== null ? ` (lane PR #${fix.prNumber})` : ''}`,
  );
  return [
    '## Summary',
    '',
    `The issue factory developed this feature on the lane \`${lane.branch}\`. This pull request merges it into \`${into}\`.`,
    '',
    ...input.carriedNote,
    block('summary', {}, ''),
    '',
    issues.length > 0 ? 'Issues merged into the lane:' : 'No issue was merged into the lane yet.',
    ...issues,
    '',
    '## Evidence',
    '',
    'Each fix was proved on its own pull request into the lane, and reviewed there on its own.',
    '',
    ...input.fixes.map((fix) => `${evidenceOf(fix)}\n`),
    picksText(input.picks),
    '',
    `**CI on \`${into}\`:**`,
    '',
    block('ci', { state: 'pending' }, PENDING_CI),
    '',
    '## Review',
    '',
    block('review', {}, PENDING_REVIEW),
    '',
    '## Merge Danger',
    '',
    block('danger', {}, PENDING_DANGER),
    '',
    areasText(input.files),
    '',
    '**A person must review and merge it.** The factory does not merge it, and it was not reviewed as a whole: each task was reviewed on its own, and a sync an agent settled was not reviewed at all.',
    '',
    block('analysis', { state: 'pending', head: input.head, into }, ''),
  ].join('\n');
}

// ── Gathering it ───────────────────────────────────────────────

/** The issues the lane's runs merged, oldest first, each with its pull request. */
async function mergedFixes(
  lane: Pick<FactoryLaneView, 'factoryId' | 'name'>,
): Promise<Array<Omit<FinishFix, 'evidence'>>> {
  const rows = await db
    .select({
      issueNumber: factoryRuns.issueNumber,
      issueTitle: factoryRuns.issueTitle,
      prUrl: factoryRuns.prUrl,
    })
    .from(factoryRuns)
    .where(
      and(
        eq(factoryRuns.factoryId, lane.factoryId),
        eq(factoryRuns.lane, lane.name),
        eq(factoryRuns.state, 'merged'),
      ),
    )
    .orderBy(asc(factoryRuns.completedAt));
  const seen = new Set<number>();
  return rows.flatMap((row) => {
    if (row.issueNumber <= 0 || seen.has(row.issueNumber)) return [];
    seen.add(row.issueNumber);
    return [
      {
        issueNumber: row.issueNumber,
        issueTitle: row.issueTitle ?? null,
        prNumber: row.prUrl ? prNumberOf(row.prUrl) : null,
      },
    ];
  });
}

async function picksOf(
  reports: FactoryLaneReportReads,
  into: string,
  head: string,
): Promise<FinishPicks> {
  const pairs = await reports.pickPairs(into, head);
  if (pairs.isErr()) return { kind: 'picked', total: 0, changed: [], unread: 0 };
  const changed: Array<{ sha: string; carries: string; title: string }> = [];
  let unread = 0;
  for (const pair of pairs.value) {
    const [picked, original] = await Promise.all([
      reports.commitPatch(pair.sha),
      reports.commitPatch(pair.carries),
    ]);
    if (picked.isErr() || original.isErr()) unread += 1;
    else if (picked.value !== original.value) changed.push(pair);
  }
  return { kind: 'picked', total: pairs.value.length, changed, unread };
}

/**
 * Read on GitHub what the finish's description is written from. Without the
 * report reads (a host without them), the issues alone, with no evidence.
 */
export async function gatherFinishReport(
  reports: FactoryLaneReportReads | undefined,
  lane: Pick<FactoryLaneView, 'factoryId' | 'name' | 'branch'>,
  into: string,
  head: string,
  carriedNote: string[],
  carried: boolean,
): Promise<FinishReportInput> {
  const fixes = await mergedFixes(lane);
  const base = { lane: { name: lane.name, branch: lane.branch }, into, head, carriedNote };
  if (!reports) {
    return {
      ...base,
      fixes: fixes.map((fix) => ({ ...fix, evidence: null })),
      picks: carried ? { kind: 'picked', total: 0, changed: [], unread: 0 } : { kind: 'from-lane' },
      files: null,
    };
  }
  const withEvidence = await Promise.all(
    fixes.map(async (fix) => {
      if (fix.prNumber === null) return { ...fix, evidence: null };
      const pull = await reports.pullRequest(fix.prNumber);
      return { ...fix, evidence: pull.isOk() ? extractEvidence(pull.value.body) : null };
    }),
  );
  const files = await reports.changedFiles(into, head);
  return {
    ...base,
    fixes: withEvidence,
    picks: carried ? await picksOf(reports, into, head) : { kind: 'from-lane' },
    files: files.isOk() ? files.value : null,
  };
}

// ── CI, once the checks ended ──────────────────────────────────

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);

/** The checks of the head as the CI block's text, or null while one still runs. */
function ciText(runs: LaneCheckRun[], sha: string): string | null {
  if (runs.length === 0 || runs.some((run) => run.status !== 'completed')) return null;
  const names = (filter: (run: LaneCheckRun) => boolean) =>
    runs.flatMap((run) => (filter(run) ? [run.name] : [])).sort((a, b) => a.localeCompare(b));
  const failed = names((run) => FAILED.has(run.conclusion ?? ''));
  const skipped = names((run) => run.conclusion === 'skipped' || run.conclusion === 'neutral');
  const passed = names((run) => run.conclusion === 'success');
  const list = (items: string[]) => items.map((name) => `*${name}*`).join(', ');
  return [
    `On commit \`${sha.slice(0, 9)}\`:`,
    failed.length > 0 ? `- **Failed (${failed.length}):** ${list(failed)}` : '',
    `- **Passed (${passed.length}):** ${passed.length > 0 ? list(passed) : 'none'}`,
    skipped.length > 0 ? `- **Skipped (${skipped.length}):** ${list(skipped)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ── The analysis agent ─────────────────────────────────────────

/** What the analysis agent answers, as one fenced json block. */
export const laneFinishAnalysisSchema = z
  .object({
    summary: z.string().min(1).max(8000),
    door: z.enum(['one-way', 'two-way']),
    doorReason: z.string().min(1).max(1000),
    blastRadius: z.enum(['narrow', 'moderate', 'wide']),
    risks: z
      .array(z.object({ area: z.string().min(1).max(200), risk: z.string().min(1).max(1000) }))
      .max(20),
    /** The review of the lane as a whole, on the two axes of the `code-review` skill. */
    findings: z
      .array(
        z.object({
          axis: z.enum(['spec', 'standards']),
          severity: z.enum(['critical', 'high', 'medium', 'low']),
          title: z.string().min(1).max(300),
          detail: z.string().max(2000).optional(),
          path: z.string().max(500).optional(),
          /** Standards only: the written rule it breaks. Absent: a code smell. */
          rule: z.string().max(500).optional(),
        }),
      )
      .max(40)
      .default([]),
  })
  .strict();
export type LaneFinishAnalysis = z.infer<typeof laneFinishAnalysisSchema>;

/** The read-only agent that analyses a finish's diff. Absent: the server's text stays. */
export interface LaneFinishAnalyst {
  /** Start a read-only thread checked out at `branch` (the finish's head). */
  start(input: {
    title: string;
    prompt: string;
    branch: string;
  }): Promise<{ threadId: string } | { error: string }>;
  /** The thread's status and when its last turn ended, or null when it is gone. */
  turn(threadId: string): Promise<{ status: string; completedAt: string | null } | null>;
  /** The thread's answer, read from its final message. */
  result(threadId: string): Promise<Result<LaneFinishAnalysis, string>>;
  /** The thread is done with: end it and free its checkout. */
  retire?(threadId: string): Promise<void>;
}

/** What the analysis agent is asked. */
function analysisPrompt(input: { prNumber: number; head: string; into: string }): string {
  const { prNumber, head, into } = input;
  return [
    `You analyse pull request #${prNumber}, which merges \`${head}\` into \`${into}\`. It bundles the fixes the issue factory made on one lane; each fix was reviewed on its own, but nobody reviewed them together. A person will review and merge it, and reads what you write in its description.`,
    '',
    `Read the change with \`git diff origin/${into}...HEAD\` and \`git log --oneline origin/${into}..HEAD\` (each commit names its issue). Read the code around what changed where you need to understand what it affects.`,
    '',
    'Write:',
    '- `summary`: markdown for the Summary section. A ```text tree of the commits grouped by area (frontend checkout, payments, observability…), each commit as `<short sha> <what it does> (#<issue>)` with the main files it touches. Brief, no preamble.',
    '- `door`: `two-way` if reverting the merge undoes it; `one-way` if any commit migrates or deletes data, renames or removes something other code or services use, or changes a public contract. `doorReason` says which and why, in one or two sentences.',
    '- `blastRadius`: `narrow`, `moderate` or `wide`: how much of the product a regression here could reach.',
    '- `risks`: for each area a regression could hurt, what could break and for whom, and what the reviewer should check. Only risks the diff shows; no generic advice.',
    '- `findings`: a review of the lane as a whole, which nobody has done: each fix was reviewed alone, and what an agent settled in a sync or a pick was not reviewed at all. Two axes, apart:',
    '  - `spec`: does the bundle do what its issues ask (each commit names its issue), and do the fixes still work together: two fixes that undo or contradict each other, a caller one fix broke for another, a conflict settled wrongly.',
    "  - `standards`: does it follow the repository's written standards (`CLAUDE.md` and `AGENTS.md` at the root and in the folders it touches, `CONTRIBUTING.md`, `CODING_STANDARDS.md`, guides under `docs/`): cite the broken one in `rule` as `<file>: <rule>`. Also code smells only the bundle shows (the same logic added by two fixes, scattered edits for one concern): those have no `rule` and are at most `low`.",
    '  If you have a tool to start sub-agents (`Agent` or `Task`), run the two axes as two sub-agents at once, `subagent_type: "general-purpose"`, in the foreground, each with a fresh context; otherwise do Spec, then Standards. Keep each finding\'s `axis`, and do not merge or rerank the two lists. Report only what you verified in the code.',
    '',
    'Change nothing: you only read. End with ONE fenced json block and nothing after it:',
    '',
    '```json',
    '{"summary": "…", "door": "two-way", "doorReason": "…", "blastRadius": "moderate", "risks": [{"area": "…", "risk": "…"}], "findings": [{"axis": "spec", "severity": "high", "title": "…", "detail": "…", "path": "…"}]}',
    '```',
  ].join('\n');
}

/** The review of the lane as a whole, its two axes apart (a smell marked as one). */
function reviewText(analysis: LaneFinishAnalysis): string {
  const line = (finding: LaneFinishAnalysis['findings'][number]) => {
    const where = finding.path ? ` \`${finding.path}\`` : '';
    const rule = finding.rule
      ? ` (${finding.rule})`
      : finding.axis === 'standards'
        ? ' (smell)'
        : '';
    const detail = finding.detail ? `\n  ${finding.detail}` : '';
    return `- **${finding.severity}**${where}: ${finding.title}${rule}${detail}`;
  };
  const axis = (title: string, name: 'spec' | 'standards') => {
    const items = analysis.findings.filter((finding) => finding.axis === name).map(line);
    return [`**${title}**`, ...(items.length > 0 ? items : ['- Nothing found.'])].join('\n');
  };
  return [
    axis('Spec', 'spec'),
    '',
    axis('Standards', 'standards'),
    '',
    "_Written by the factory's analysis agent from the diff, for the reviewer: it approves nothing._",
  ].join('\n');
}

function dangerText(analysis: LaneFinishAnalysis): string {
  return [
    `**Door:** ${analysis.door}. ${analysis.doorReason}`,
    '',
    `**Blast Radius:** ${analysis.blastRadius}`,
    ...(analysis.risks.length > 0
      ? ['', ...analysis.risks.map((risk) => `- **${risk.area}:** ${risk.risk}`)]
      : []),
    '',
    "_Written by the factory's analysis agent from the diff; check it against the code._",
  ].join('\n');
}

// ── The watcher's half ─────────────────────────────────────────

export interface LaneFinishReportDeps {
  lanes: Pick<FactoryLanesRepository, 'list' | 'setFinishAnalysisThread'>;
  reports: FactoryLaneReportReads;
  analyst?: LaneFinishAnalyst;
  now?: () => number;
}

/**
 * Complete the description of each open finish pull request: its CI once
 * the checks ended (again after a new head), and the analysis agent's
 * Summary and Merge Danger.
 */
export function createLaneFinishReport(deps: LaneFinishReportDeps) {
  const now = deps.now ?? Date.now;

  function ci(body: string, headSha: string, runs: LaneCheckRun[] | null): string {
    const current = readBlock(body, 'ci');
    if (!current || !runs) return body;
    if (current.attrs.state === 'done' && current.attrs.sha === headSha) return body;
    const text = ciText(runs, headSha);
    if (text === null) {
      // A new head while the block shows the old one: it waits again.
      return current.attrs.state === 'pending'
        ? body
        : replaceBlock(body, 'ci', { state: 'pending' }, PENDING_CI);
    }
    return replaceBlock(body, 'ci', { state: 'done', sha: headSha }, text);
  }

  const failedAnalysis = (body: string) => replaceBlock(body, 'analysis', { state: 'failed' }, '');

  /** Start the analysis agent at the finish's head: the block then names its thread. */
  async function startAnalysis(
    analyst: LaneFinishAnalyst,
    body: string,
    at: { prNumber: number; lane: string; head: string; into: string },
  ): Promise<string> {
    const started = await analyst.start({
      title: `[Factory finish analysis] ${at.lane} #${at.prNumber}`.slice(0, 200),
      prompt: analysisPrompt(at),
      branch: at.head,
    });
    if ('error' in started) {
      log.warn('Issue factory finish analysis could not start', {
        namespace: 'factory',
        lane: at.lane,
        prNumber: at.prNumber,
        error: started.error,
      });
      return failedAnalysis(body);
    }
    const running = { state: 'running', thread: started.threadId, since: String(now()) };
    return replaceBlock(body, 'analysis', running, '');
  }

  /**
   * The running agent's answer into the body once its turn ended (or it ran
   * past the limit, or its thread is gone); the body unchanged while it runs.
   */
  async function concludeAnalysis(
    analyst: LaneFinishAnalyst,
    body: string,
    run: { thread: string; since: number; prNumber: number; lane: string },
  ): Promise<string> {
    const turn = await analyst.turn(run.thread);
    const ended = turn !== null && ENDED_THREAD.has(turn.status);
    if (turn && !ended && now() - run.since <= ANALYSIS_LIMIT_MS) return body;
    const answer = ended ? await analyst.result(run.thread) : null;
    await analyst.retire?.(run.thread);
    if (!answer || answer.isErr()) {
      log.warn('Issue factory finish analysis gave no answer', {
        namespace: 'factory',
        lane: run.lane,
        prNumber: run.prNumber,
        error: answer?.error ?? (turn ? 'it took too long' : 'its thread is gone'),
      });
      return failedAnalysis(body);
    }
    const withSummary = replaceBlock(body, 'summary', {}, answer.value.summary.trim());
    const withReview = replaceBlock(withSummary, 'review', {}, reviewText(answer.value));
    const withDanger = replaceBlock(withReview, 'danger', {}, dangerText(answer.value));
    return replaceBlock(withDanger, 'analysis', { state: 'done' }, '');
  }

  /** Move the analysis block one step: start the agent, or read its answer. */
  async function analysis(body: string, prNumber: number, lane: string): Promise<string> {
    const marker = readBlock(body, 'analysis');
    const analyst = deps.analyst;
    if (!marker || !analyst) return body;
    const { state, head, into, thread, since } = marker.attrs;
    if (state === 'pending' && head && into) {
      return startAnalysis(analyst, body, { prNumber, lane, head, into });
    }
    if (state !== 'running' || !thread) return body;
    return concludeAnalysis(analyst, body, {
      thread,
      since: Number(since ?? now()),
      prNumber,
      lane,
    });
  }

  /**
   * Keep the lane's analysis thread as the description names it: the running
   * agent's thread, cleared once it concluded or failed (the board opens it).
   */
  async function recordAnalysisThread(lane: FactoryLaneView, body: string): Promise<void> {
    const marker = readBlock(body, 'analysis')?.attrs;
    const thread = marker?.state === 'running' ? (marker.thread ?? null) : null;
    if (thread === lane.finishAnalysisThreadId) return;
    const saved = await deps.lanes.setFinishAnalysisThread(lane.id, thread);
    if (saved.isErr()) {
      log.warn('Issue factory could not record a finish analysis thread', {
        namespace: 'factory',
        lane: lane.name,
        error: saved.error.message,
      });
    }
  }

  async function complete(lane: FactoryLaneView): Promise<void> {
    const prNumber = lane.finishPrNumber;
    if (prNumber === null) return;
    const pull = await deps.reports.pullRequest(prNumber);
    if (pull.isErr()) return;
    const { body, headSha } = pull.value;
    const ciState = readBlock(body, 'ci')?.attrs;
    const needsCi = ciState && !(ciState.state === 'done' && ciState.sha === headSha);
    const runs = needsCi ? await deps.reports.checkRuns(headSha) : null;
    const withCi = ci(body, headSha, runs?.isOk() ? runs.value : null);
    const next = await analysis(withCi, prNumber, lane.name);
    await recordAnalysisThread(lane, next);
    if (next === body) return;
    const saved = await deps.reports.setPullRequestBody(prNumber, next);
    if (saved.isErr()) {
      log.warn('Issue factory could not update a finish pull request description', {
        namespace: 'factory',
        lane: lane.name,
        prNumber,
        error: saved.error.message,
      });
    }
  }

  return {
    tick: (factoryId: string): Promise<void> =>
      stepEachActiveLane(
        deps.lanes,
        factoryId,
        (lane) => lane.finishPrNumber !== null,
        complete,
        'Issue factory finish description step failed',
      ),
  };
}
