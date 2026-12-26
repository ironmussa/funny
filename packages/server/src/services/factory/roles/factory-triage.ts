/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Triage of a factory run's issue (change factory-agent-roles, D4, D5): a
 * read-only agent on its own thread reads the issue and answers whether it can
 * be worked unattended.
 *
 * - `ready`: its contract (acceptance criteria, likely paths, risk hints) is
 *   stored on the run and goes to the implementing agent and the reviewer.
 * - `needs_info` / `too_big`: the server posts ONE comment on the issue from a
 *   fixed template and parks the run in `needs_info`, where it holds no slot.
 *   The agent's words never reach GitHub as they are: at most five items of
 *   300 characters, with mentions and links removed.
 * - `too_big` with the factory's `split` setting: the server opens one issue
 *   per part (the same sanitized items, plus the parent's text for context),
 *   queues them in this factory with the run's flow, comments the list on the
 *   parent, takes the factory's label off it and ends the run `done`. A part
 *   issue is never split by itself again (`SPLIT_MARKER`): triage comments the
 *   split on it instead. Nothing opened: the split is commented as without
 *   the setting.
 * - `too_big` naming `existing` issues (a tracking issue's sub-issues, the
 *   parts of an earlier split): they are listed, never opened again. When
 *   every part is an existing issue, nothing is opened: the issue is
 *   commented, let go and the run ends `done`.
 * - `already_done`: what the issue asks is already true of the code. The
 *   server comments the agent's evidence on the issue (the same sanitized
 *   items), closes it as completed and ends the run `done`. When it cannot
 *   close the issue, the run parks in `needs_info` with the evidence posted,
 *   so a person closes it.
 * - `not_actionable`: no change to the repository would fix what the issue
 *   reports (a client's network, an outage of a service it does not
 *   configure). Handled as `already_done`, with the issue closed as not
 *   planned.
 * - No valid result after one request to emit it again: the run goes on
 *   without a contract (the reviewer then judges against the issue).
 * - A ready run whose likely paths overlap those of a run in progress leaves
 *   its slot and waits in the queue, keeping its contract (a soft hold: the
 *   paths are a prediction, and the merge lane tests every change anyway).
 *   When it comes back and a run that changed those paths merged into its base
 *   meanwhile, the contract was written for code that changed: triage runs
 *   again on a new thread (a duplicate of the merged work is then
 *   `already_done`). A contract that came from an approved spec is kept.
 *
 * One issue per triage, never a batch: issue text is untrusted, and one issue
 * must not steer another's contract.
 */

import {
  FACTORY_RUN_REASON_TEXT,
  MAX_TRIAGE_ITEM_CHARS,
  triageResultSchemaFor,
  MAX_TRIAGE_ITEMS,
  type FactoryChangeKind,
  type FactoryTriage,
  type FactoryTriageResult,
} from '@funny/shared/contracts/factory';
import type { ActionResult, TriageOpts } from '@funny/workflows/compiler';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { issueInputs, issueInstruction, type FactoryIssueText } from '../host/index.js';
import {
  READ_ONLY_SHELL_RULE,
  type RoleAnswer,
  type RoleAgent,
  type RoleRequest,
  type RoleRunner,
} from '../role-runner/index.js';
import { HIGH_RISK_HOLD, type IssueRunScope, type UpdateRunInput } from '../runs/index.js';
import { globsOverlap, overlappingIssues } from './factory-path-overlap.js';
import {
  changeKindRule,
  proceed,
  withChangeKind,
  type ChangeKindDeps,
} from './factory-triage-kind.js';

/** Why a run parked on its issue waits (shown in the run row). */
export const NEEDS_INFO_REASON = FACTORY_RUN_REASON_TEXT['needs-info'];

/** The first line of the comment triage posts on an issue. */
export const TRIAGE_QUESTIONS_LINE =
  'The issue factory needs more information before it can work on this issue:';
export const TRIAGE_TOO_BIG_LINE =
  'The issue factory found this issue too large to work in one change. A possible split:';
export const TRIAGE_ALREADY_DONE_LINE =
  'The issue factory found that what this issue asks is already done, and closed it:';
export const TRIAGE_ALREADY_DONE_OPEN_LINE =
  'The issue factory found that what this issue asks is already done, but could not close it. Close it if you agree:';
export const TRIAGE_SPLIT_LINE =
  'The issue factory found this issue too large to work in one change, and opened its parts as issues:';
/**
 * Marks an issue the factory opened as a part of a split, with its parent. A
 * part is never split automatically again, so a split cannot grow by itself;
 * an issue whose author writes the marker only loses the automatic split.
 */
export const SPLIT_MARKER = 'funny-factory-split-of:';
/** The most of the parent's description a part issue carries. */
const MAX_PARENT_BODY = 20_000;
const MAX_PART_TITLE = 120;
export const TRIAGE_NOT_ACTIONABLE_LINE =
  'The issue factory found nothing to change in this repository for this issue, and closed it:';
export const TRIAGE_NOT_ACTIONABLE_OPEN_LINE =
  'The issue factory found nothing to change in this repository for this issue, but could not close it. Close it if you agree:';
const TRIAGE_FOOTER =
  '_Edit the issue or comment here; the factory looks at it again when the issue changes._';
const ALREADY_DONE_FOOTER =
  '_Reopen the issue and say what is still missing if this is wrong; the factory picks it up again when it carries its label._';

const NOT_ACTIONABLE_FOOTER =
  '_Reopen the issue and say what should change in the code if this is wrong; the factory picks it up again when it carries its label._';

/** One item as it may appear on GitHub: no mention, no link, one line, bounded. */
function publicItem(text: string): string {
  const plain = text
    // A markdown link keeps its text; a bare URL goes away.
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/@(?=[\w-])/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > MAX_TRIAGE_ITEM_CHARS
    ? `${plain.slice(0, MAX_TRIAGE_ITEM_CHARS - 1)}…`
    : plain;
}

/** The items triage gave, as they are posted: the first five that still say something. */
export function publicItems(items: readonly string[]): string[] {
  return items
    .flatMap((item) => {
      const shown = publicItem(item);
      return shown.length > 0 ? [shown] : [];
    })
    .slice(0, MAX_TRIAGE_ITEMS);
}

const COMMENT_FIRST_LINE = {
  needs_info: TRIAGE_QUESTIONS_LINE,
  too_big: TRIAGE_TOO_BIG_LINE,
  already_done: TRIAGE_ALREADY_DONE_LINE,
  already_done_open: TRIAGE_ALREADY_DONE_OPEN_LINE,
  not_actionable: TRIAGE_NOT_ACTIONABLE_LINE,
  not_actionable_open: TRIAGE_NOT_ACTIONABLE_OPEN_LINE,
} as const;

/** The footer of the comment on an issue the factory closed; the others ask for an edit. */
const CLOSED_FOOTER: Partial<Record<keyof typeof COMMENT_FIRST_LINE, string>> = {
  already_done: ALREADY_DONE_FOOTER,
  not_actionable: NOT_ACTIONABLE_FOOTER,
};

/** The answers that close the issue: how GitHub records the close, and the metric. */
const CLOSING = {
  already_done: { reason: 'completed', error: 'The issue is already done' },
  not_actionable: { reason: 'not_planned', error: 'Nothing to change for the issue' },
} as const;
type ClosingDecision = keyof typeof CLOSING;
/** Why the factory closes an issue, as GitHub names it. */
export type IssueCloseReason = (typeof CLOSING)[ClosingDecision]['reason'];

type TriageCommentKind = keyof typeof COMMENT_FIRST_LINE;

/** The comment of a run parked on its issue: an issue the factory meant to close says it could not. */
const PARKED_COMMENT = {
  needs_info: 'needs_info',
  too_big: 'too_big',
  already_done: 'already_done_open',
  not_actionable: 'not_actionable_open',
} as const satisfies Record<string, TriageCommentKind>;

type TooBigAnswer = Extract<FactoryTriageResult, { decision: 'too_big' }>;
type NeedsSpecAnswer = Extract<FactoryTriageResult, { decision: 'needs_spec' }>;

/** The parts posted on a parked issue, then the existing issues that cover the rest. */
const withExisting = (answer: TooBigAnswer): string[] =>
  answer.existing.length > 0 ? [...answer.parts, existingLine(answer.existing)] : [...answer.parts];

/** Why the flow stopped on a run parked on its issue. */
const PARKED_ERROR = {
  needs_info: 'The issue needs more information',
  too_big: 'The issue is too large for one change',
  already_done: 'The issue looks already done; a person closes it',
  not_actionable: 'The issue looks like nothing to change; a person closes it',
} as const;

/** The issue comment: a fixed template around the sanitized items. */
export function triageComment(decision: TriageCommentKind, items: readonly string[]): string {
  const first = COMMENT_FIRST_LINE[decision];
  return [
    first,
    publicItems(items)
      .map((item) => `> - ${item}`)
      .join('\n'),
    CLOSED_FOOTER[decision] ?? TRIAGE_FOOTER,
  ].join('\n\n');
}

/** Whether the issue is a part the factory opened in a split. */
export const isSplitPart = (issue: FactoryIssueText | null): boolean =>
  issue !== null && issue.body.includes(SPLIT_MARKER);

/** Mentions turned into plain text, so copying a description pings nobody again. */
const withoutMentions = (text: string): string => text.replace(/@(?=[\w-])/g, '');

/** The title and body of an issue to open. */
interface SplitPartIssue {
  title: string;
  body: string;
}

/** The issue opened for part `index` (from 0) of `parts`, already sanitized by `publicItems`. */
export function splitPartIssue(input: {
  parent: { number: number; title: string; body: string | null };
  parts: readonly string[];
  index: number;
}): SplitPartIssue {
  const { parent, parts, index } = input;
  const part = parts[index];
  const position = `${index + 1}/${parts.length}`;
  const short = part.length > MAX_PART_TITLE ? `${part.slice(0, MAX_PART_TITLE - 1)}…` : part;
  const parentBody = withoutMentions(parent.body?.trim() ?? '');
  const context =
    parentBody.length > 0
      ? [
          `<details><summary>The description of #${parent.number}</summary>`,
          '',
          parentBody.length > MAX_PARENT_BODY
            ? `${parentBody.slice(0, MAX_PARENT_BODY)}\n\n_(cut)_`
            : parentBody,
          '',
          '</details>',
        ].join('\n')
      : null;
  return {
    title: `${short} (part ${position} of #${parent.number})`,
    body: [
      part,
      `Part ${position} of #${parent.number} (${withoutMentions(parent.title)}). The issue factory opened it when it found #${parent.number} too large for one change. Do only this part; the other parts are their own issues.`,
      ...(context ? [context] : []),
      `<!-- ${SPLIT_MARKER} #${parent.number} -->`,
    ].join('\n\n'),
  };
}

/** The comment on a split issue: the parts opened, and the ones that could not be. */
export function splitComment(
  parts: readonly string[],
  opened: readonly number[],
  existing: readonly number[] = [],
): string {
  const missing = parts.slice(opened.length);
  return [
    TRIAGE_SPLIT_LINE,
    opened.map((number, index) => `- #${number}: ${parts[index]}`).join('\n'),
    ...(existing.length > 0 ? [existingLine(existing)] : []),
    ...(missing.length > 0
      ? [
          'These parts could not be opened; open them by hand:',
          missing.map((part) => `> - ${part}`).join('\n'),
        ]
      : []),
    '_The factory works on the parts and no longer on this issue. Close it when they are done._',
  ].join('\n\n');
}

/** The existing issues a split names instead of opening them again. */
const existingLine = (existing: readonly number[]): string =>
  `Already tracked by existing issues, not opened again: ${existing.map((n) => `#${n}`).join(', ')}.`;

export const TRIAGE_COVERED_LINE =
  'The issue factory found that the work of this issue is already tracked by existing issues, so it opened none:';

/** The comment on an issue whose every part is an existing issue. */
function coveredComment(existing: readonly number[]): string {
  return [
    TRIAGE_COVERED_LINE,
    existing.map((n) => `- #${n}`).join('\n'),
    '_The factory works on those issues and no longer on this one. Close it when they are done._',
  ].join('\n\n');
}

const RESULT_FORMAT = [
  'One of these five, as a fenced json block:',
  '```json',
  '{ "decision": "ready", "contract": { "acceptanceCriteria": ["<what must be true when it is done>"], "likelyPaths": ["<glob of files the change will probably touch>"], "riskHints": ["<why it may be risky, if it is>"], "lintCleanup": false, "lintRules": [] } }',
  '```',
  '```json',
  '{ "decision": "needs_info", "questions": ["<one question the issue must answer>"] }',
  '```',
  '```json',
  '{ "decision": "too_big", "parts": ["<one part that could be its own issue>"], "existing": [123] }',
  '```',
  '```json',
  '{ "decision": "already_done", "evidence": ["<what shows it is done: the commit or pull request, the check that passes now>"] }',
  '```',
  '```json',
  '{ "decision": "not_actionable", "evidence": ["<what shows no change to this repository would fix it>"] }',
  '```',
].join('\n');

/** The answer's format, with the fields this flow asks for. */
const resultFormat = (specStep: boolean, changeKinds: readonly FactoryChangeKind[]): string =>
  withChangeKind(specStep ? RESULT_FORMAT_WITH_SPEC : RESULT_FORMAT, changeKinds);

/** The `needs_spec` answer, offered only when the run's flow has a `spec` step. */
const NEEDS_SPEC_CHOICE =
  "- `needs_spec`: the issue is clear enough to work, but it leaves product decisions open that a wrong guess would waste: where an affordance lives, what it applies to, what happens at its edges, what a user sees when it fails. Not a technical choice the code answers (decide those and answer `ready`), and not a missing fact only the issue's author knows (that is `needs_info`). List the open decisions (at most ten), each with the answers you see, and in `findings` what you learned in the code (at most ten lines). Nothing is posted on the issue: the team settles them with a spec writer.";

const RESULT_FORMAT_WITH_SPEC = [
  RESULT_FORMAT.replace('One of these five', 'One of these six'),
  '```json',
  '{ "decision": "needs_spec", "decisions": [{ "question": "<an open product decision>", "options": ["<a possible answer>"] }], "findings": ["<what the code shows about it>"] }',
  '```',
].join('\n');

function triagePrompt(input: {
  repo: string;
  issueNumber: number;
  issueUrl: string | null;
  issue: FactoryIssueText | null;
  /** Likely paths of the factory's runs in progress. */
  busyPaths: readonly string[];
  /** Whether `needs_spec` is offered (the run's flow has a `spec` step). */
  specStep?: boolean;
  /** The kinds of change the flow allows; with none, triage is not asked for one. */
  changeKinds?: readonly FactoryChangeKind[];
  /** A second triage: a change to the files this issue needs merged while its run waited. */
  afterMerge?: boolean;
}): string {
  const busy =
    input.busyPaths.length > 0
      ? [
          'Other changes in progress touch these paths (name the same paths if this issue needs them; do not avoid them):',
          ...input.busyPaths.slice(0, 50).map((path) => `- ${path}`),
        ].join('\n')
      : null;
  return [
    'You triage a GitHub issue for an automated factory. You work unattended and only read: do not edit, commit or push anything, and do not start the work.',
    '',
    `The issue is #${input.issueNumber} of ${input.repo}${input.issueUrl ? ` (${input.issueUrl})` : ''}.`,
    issueInstruction(input.issueNumber, input.issue),
    'Then read the code it is about in the checkout.',
    ...(input.afterMerge
      ? [
          'This issue was triaged before, and waited for another change to the same files. That change merged, and the checkout has it. First check whether what the issue asks is now true of the code (`already_done`); if it is not, answer for the code as it is now.',
        ]
      : []),
    READ_ONLY_SHELL_RULE,
    // Seen in a real run: a contract without the changelog line the repository's
    // CI requires cost the implementer a CI round to find it out.
    'Also read what the repository requires of every change before it merges: its CI workflows (`.github/workflows/`), the scripts they run, and its contributing notes (`CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`). Each requirement this change must meet (a changelog line, a test next to the code, a lint or format step) is an acceptance criterion of the contract, naming the file or script that enforces it.',
    '',
    'Decide one of:',
    '- `ready`: an agent can do it without asking anyone. Write its contract: acceptance criteria someone could check against the code, the files it will probably touch (globs, at most 50: files that exist, or new source files the change will add; leave out a test file that does not exist yet, and a glob that only stands for one), and risk hints only when the change is risky (it changes a migration, authentication, a public API, CI, or deletes data).',
    'Set `lintCleanup` to true only when the issue asks for nothing but clearing lint or type-check warnings and must not change what the code does (for example "clear rule X in package Y"). A feature, a bug fix or a refactor that also changes behavior is false, whatever it is called. When true, list in `lintRules` every rule the issue asks to clear, as the linter names it (`eslint/max-lines`, `anti-slop/no-unknown-returns`); when the issue does not name its rules, list the ones its warnings come from. The factory does not hold a lint cleanup for its size only when every rule is one whose fix cannot change behavior (splitting long functions or files, sorting imports), so name them all and add a risk hint about the size only when one of them can change behavior.',
    ...changeKindRule(input.changeKinds ?? []),
    '- `needs_info`: something the issue must say is missing or ambiguous, and a wrong guess would waste the work. Ask at most five short questions. Do not ask what the code already answers.',
    "- `too_big`: it is several independent changes. Propose the parts. A part an existing issue already covers (a sub-issue the issue lists, a part of an earlier split, an issue it names as already opened) is not a part: put that issue's number in `existing` and do not describe it in `parts`. When every part is an existing issue, `parts` is empty. Never write a part that only points at another issue.",
    '- `already_done`: what the issue asks is already true of the code in the checkout (it duplicates work already merged, or a fix already landed), so there is nothing to change. Run the check the issue names (its lint, test or command) in the checkout and see it pass: that output is the evidence, with the commit or pull request that did the work. Files, tests or commits that merely exist are not evidence, and neither is another issue being closed. The factory closes the issue on your answer: when you could not run the check, or it does not pass, it is not `already_done`.',
    "- `not_actionable`: no change to this repository would fix what the issue reports. The failure is outside the code: a user's device or network dropped a request, or a service this repository neither contains nor configures was down or slow. The evidence is what in the issue and in the code shows it (the host that failed and that the repository does not own it; that the code already retries, times out and tells the user). It is not `not_actionable` when a change here would reasonably make it better: a request with no retry, timeout or message for the user where the repository's other requests have one is `ready`, and a report you cannot place is `needs_info`. The factory closes the issue on your answer.",
    ...(input.specStep ? [NEEDS_SPEC_CHOICE] : []),
    'Prefer `ready` when a reasonable decision can be made and stated.',
    ...(busy ? ['', busy] : []),
    '',
    'End your final message with exactly one fenced json block, and nothing after it.',
    resultFormat(input.specStep ?? false, input.changeKinds ?? []),
  ].join('\n');
}

/** What the factory's `split` setting needs: open, queue, and let go of the parent. */
export interface FactorySplitDeps {
  /** Open one issue in the run's repository; its number. */
  openIssue(issue: { title: string; body: string }): Promise<Result<number, string>>;
  /** Queue the opened parts in this factory, with the run's flow, under their titles. */
  queue(parts: { number: number; title: string }[]): Promise<void>;
  /**
   * Take the factory's label off the parent, so it is not admitted again. When
   * some part could not be opened (`complete: false`), hand it to a person too.
   */
  release(complete: boolean): Promise<void>;
}

export interface FactoryTriageDeps extends ChangeKindDeps {
  scope: IssueRunScope;
  /**
   * The triage thread's agent from the step's options (openspec
   * factory-stage-agents); the error says why it must not start.
   */
  agent(opts: TriageOpts): Promise<Result<RoleAgent, string>>;
  issueUrl: string | null;
  /** What the run already stores of its triage (a resumed run, or one back from a hold). */
  stored: FactoryTriage | null;
  /**
   * The run's flow has a `spec` step (openspec factory-spec-node): triage is
   * offered `needs_spec`, which is an invalid answer otherwise. That step, not
   * triage, parks the run for a spec.
   */
  specStep?: boolean;
  /** Triage threads started before this are not this attempt's. */
  since: string;
  signal: AbortSignal;
  /**
   * The triage thread's lifecycle (`role-runner`): adopted by its title or
   * launched read-only, waited for, read, noted on the run, and its checkout
   * freed once the answer is acted on.
   */
  roles: RoleRunner;
  worktreeBase(): Promise<{ baseBranch?: string; baseFromRemote?: boolean } | { error: string }>;
  /** Post a comment on the run's issue. */
  comment(body: string): Promise<Result<void, string>>;
  /** Take the factory's label off the issue, so it is not admitted again. */
  dropLabel?(): Promise<void>;
  /**
   * Close the run's issue: as completed (`already_done`) or as not planned
   * (`not_actionable`). Absent: a person closes it.
   */
  closeIssue?(reason: IssueCloseReason): Promise<Result<void, string>>;
  /** Present when the factory opens a too-large issue's parts as issues (its `split` setting). */
  split?: FactorySplitDeps;
  /** When the issue last changed, by GitHub's clock (read after the comment); null when unreadable. */
  issueUpdatedAt?(): Promise<string | null>;
  /** The issue's text: the triage agent has no network to read it. Null when unreadable. */
  issueText?(): Promise<FactoryIssueText | null>;
  /**
   * How a triage thread's last turn ended (openspec
   * factory-account-limit-pause, D6): its status, and whether the account
   * usage limit cut it. Null, or absent: unknown.
   */
  lastTurn?(threadId: string): Promise<{ status: string; accountLimit: boolean } | null>;
  /** The likely paths of the factory's other runs in progress, by issue. */
  busyPaths?(): Promise<BusyPaths[]>;
  /** Globs whose files never make this run wait for another (the factory's `overlapIgnoredPaths`). */
  overlapIgnoredPaths?: readonly string[];
  /**
   * Leave the slot and wait in the queue behind `blockers` (a compare-and-set
   * from `triaging`), storing `triage` (the contract, marked as held) in the
   * same write.
   */
  hold?(blockers: number[], triage: FactoryTriage): Promise<boolean>;
  /**
   * The paths changed by the factory's runs that merged into this run's base
   * branch after `at`. Absent: a run back from a path hold keeps its contract.
   */
  mergedPathsSince?(at: string): Promise<string[]>;
  /**
   * Run `work` (record the contract, then check the paths) alone among the
   * factory's runs, so two triages that finish together cannot both miss the
   * other's paths. Default: no exclusion.
   */
  exclusive?<T>(work: () => Promise<T>): Promise<T>;
  record(input: UpdateRunInput): Promise<void>;
  count(event: string): Promise<void>;
  /** What triage decided, as the triage gate's decision (openspec factory-gate-outcomes). */
  noteDecision?(triage: FactoryTriage): Promise<void>;
}

/** The parts a resumed run already opened from the same triage thread; none otherwise. */
function resumedParts(stored: FactoryTriage | null, threadId: string): number[] {
  if (stored?.decision !== 'too_big' || stored.threadId !== threadId) return [];
  return stored.splitInto ?? [];
}

/** The parent issue a part issue names: its live text when readable, else the run's title. */
function splitParent(scope: IssueRunScope, issue: FactoryIssueText | null) {
  return {
    number: scope.issueNumber,
    title: issue?.title ?? scope.issueTitle,
    body: issue?.body ?? null,
  };
}

const STOPPED: ActionResult = { ok: false, error: 'The run was stopped.' };

/** Triage the account usage limit cut: no decision is stored, so a later attempt triages again. */
const CUT_BY_LIMIT: ActionResult = {
  ok: false,
  error: 'The account usage limit ended the triage thread before it answered.',
};

/** A split to open: the parent issue, its sanitized parts and the issues already opened. */
export interface SplitWork {
  runId: string;
  parent: { number: number; title: string; body: string | null };
  /** The parts as posted (`publicItems`). */
  parts: string[];
  /** Issues opened for the first parts by an earlier attempt, in order. */
  opened: readonly number[];
  /** Existing issues that cover the rest of the work: named, never opened. */
  existing?: readonly number[];
}

/**
 * Open the parts not opened yet, calling `progress` with the list after each
 * one so an interrupted split resumes without opening a part twice; stops at
 * the first that cannot be opened. The issues opened, the earlier ones first.
 * Shared by triage's automatic split and a member's split of a parked run.
 */
export async function openSplitParts(
  split: Pick<FactorySplitDeps, 'openIssue'>,
  work: SplitWork,
  progress: (opened: number[]) => Promise<void>,
): Promise<number[]> {
  const opened = [...work.opened];
  while (opened.length < work.parts.length) {
    const index = opened.length;
    const created = await split.openIssue(
      splitPartIssue({ parent: work.parent, parts: work.parts, index }),
    );
    if (created.isErr()) {
      log.warn('Issue factory could not open a part of a split issue', {
        namespace: 'factory',
        runId: work.runId,
        issue: work.parent.number,
        part: index + 1,
        error: created.error,
      });
      break;
    }
    opened.push(created.value);
    await progress([...opened]);
  }
  return opened;
}

/**
 * After the parts are open: queue the new ones, list them on the parent, and
 * take the factory's label off it (handing it to a person when a part is
 * missing). The comment is best effort and logged.
 */
export async function announceSplit(
  split: FactorySplitDeps,
  comment: (body: string) => Promise<Result<void, string>>,
  work: SplitWork,
  opened: readonly number[],
): Promise<void> {
  const first = work.opened.length;
  await split.queue(
    opened.slice(first).map((number, offset) => ({
      number,
      title: splitPartIssue({ parent: work.parent, parts: work.parts, index: first + offset })
        .title,
    })),
  );
  const commented = await comment(splitComment(work.parts, opened, work.existing));
  if (commented.isErr()) {
    log.warn('Issue factory could not comment the split on the issue', {
      namespace: 'factory',
      runId: work.runId,
      issue: work.parent.number,
      error: commented.error,
    });
  }
  await split.release(opened.length === work.parts.length);
}

/** A ready run waits when its paths overlap a run in progress; null when it may go on. */
async function heldForPaths(
  deps: FactoryTriageDeps,
  triage: FactoryTriage,
): Promise<ActionResult | null> {
  const paths = triage.contract?.likelyPaths ?? [];
  if (paths.length === 0 || !deps.busyPaths || !deps.hold) return null;
  const busy = await deps.busyPaths();
  const blockers = overlappingIssues(paths, busy, deps.overlapIgnoredPaths ?? []);
  if (blockers.length === 0) return null;
  if (!(await deps.hold(blockers, { ...triage, heldForPaths: true }))) return null;
  await deps.count('triage_path_hold');
  const named = blockers.map((issue) => `#${issue}`).join(', ');
  return {
    ok: false,
    error: allAwaitApproval(blockers, busy)
      ? `Waiting for ${named}: it waits for a member's approval and holds the same files.`
      : `Waiting for ${named}: it works on the same files.`,
    metadata: { outcome: 'path_hold', blockers },
  };
}

/** What a `needs_spec` answer stores (openspec factory-spec-stage). */
function needsSpecTriage(answer: NeedsSpecAnswer, threadId: string): FactoryTriage {
  return {
    decision: 'needs_spec',
    at: new Date().toISOString(),
    threadId,
    decisions: answer.decisions,
    findings: answer.findings,
  };
}

/**
 * Whether a run back from a path hold must be triaged again: a run that
 * changed its likely paths merged into its base since its contract was
 * written. An approved spec's contract is the team's and is kept.
 */
async function changedWhileHeld(deps: FactoryTriageDeps, triage: FactoryTriage): Promise<boolean> {
  const paths = triage.contract?.likelyPaths ?? [];
  if (!triage.heldForPaths || triage.fromSpec || paths.length === 0) return false;
  const merged = (await deps.mergedPathsSince?.(triage.at)) ?? [];
  return merged.some((theirs) => paths.some((mine) => globsOverlap(mine, theirs)));
}

/** Log a failed issue comment; the run goes on without it. */
function warnIfFailed(scope: IssueRunScope, result: Result<void, string>, message: string): void {
  if (result.isOk()) return;
  log.warn(message, {
    namespace: 'factory',
    runId: scope.runId,
    issue: scope.issueNumber,
    error: result.error,
  });
}

/** The flow stops: the issue was closed on triage's evidence. */
function closedResult(decision: ClosingDecision, shown: readonly string[]): ActionResult {
  return {
    ok: false,
    error: `${CLOSING[decision].error}: ${shown.join(' / ')}`,
    metadata: { outcome: decision, decision },
  };
}

/** The triage thread's request, when one must be launched. */
async function triageRequest(
  deps: FactoryTriageDeps,
  opts: TriageOpts,
  input: {
    busyPaths: string[];
    /** Read after the base is known, as before the role runner. */
    issueText: () => Promise<FactoryIssueText | null>;
    afterMerge: boolean;
  },
): Promise<Result<RoleRequest, string>> {
  const { scope } = deps;
  const agent = await deps.agent(opts);
  if (agent.isErr()) return err(agent.error);
  const base = await deps.worktreeBase();
  if ('error' in base) return err(base.error);
  const issue = await input.issueText();
  const prompt = triagePrompt({
    repo: scope.repo,
    issueNumber: scope.issueNumber,
    issueUrl: deps.issueUrl,
    issue,
    busyPaths: input.busyPaths,
    specStep: deps.specStep ?? false,
    changeKinds: deps.changeKinds ?? [],
    afterMerge: input.afterMerge,
  });
  return ok({
    subject: { role: 'triage', issueNumber: scope.issueNumber, issueTitle: scope.issueTitle },
    scope,
    base,
    agent: agent.value,
    prompt,
    roleInputs: issueInputs(scope.issueNumber, issue).roleInputs,
  });
}

/** Whether the account usage limit ended the triage thread's turn (factory-account-limit-pause, D6). */
async function cutByLimit(deps: FactoryTriageDeps, threadId: string): Promise<boolean> {
  if (!(await deps.lastTurn?.(threadId))?.accountLimit) return false;
  log.warn('Issue factory triage was cut by the account usage limit', {
    namespace: 'factory',
    runId: deps.scope.runId,
    threadId,
  });
  return true;
}

/**
 * A stored `none` whose triage thread did not complete (it failed, or was
 * stopped) is no decision: triage runs again (#130). A `none` with no thread,
 * or a thread that is gone, is kept.
 */
async function unfinishedTriage(deps: FactoryTriageDeps, stored: FactoryTriage): Promise<boolean> {
  if (!stored.threadId) return false;
  const turn = await deps.lastTurn?.(stored.threadId);
  if (!turn || turn.status === 'completed') return false;
  log.info('Issue factory triages again: its stored answer came from an unfinished thread', {
    namespace: 'factory',
    runId: deps.scope.runId,
    threadId: stored.threadId,
    status: turn.status,
  });
  await deps.count('triage_again_unfinished');
  return true;
}

/** Triage that never ran: nothing is stored, so a later attempt triages again. */
const noContract = (): FactoryTriage => ({ decision: 'none', at: new Date().toISOString() });

export function createFactoryTriage(deps: FactoryTriageDeps) {
  const { scope } = deps;
  const exclusive = deps.exclusive ?? (<T>(work: () => Promise<T>) => work());
  const goOn = (triage: FactoryTriage) => proceed(deps, triage);
  // A superseded answer (the issue changed since) decides nothing: triage runs again.
  let current: FactoryTriage | null = deps.stored?.superseded ? null : deps.stored;
  /** The thread of the superseded answer: never adopted as this attempt's. */
  let supersededThread = deps.stored?.superseded ? deps.stored.threadId : undefined;
  /** The contract a second triage replaces (the run is back from a path hold); kept when it fails. */
  let earlier: FactoryTriage | null = null;

  /** The issue's text, read once per attempt (the prompt and the split both need it). */
  let issueRead: Promise<FactoryIssueText | null> | null = null;
  const issueText = () => (issueRead ??= deps.issueText?.() ?? Promise.resolve(null));

  /** Remember what triage decided, on the run. */
  async function keep(triage: FactoryTriage): Promise<FactoryTriage> {
    current = triage;
    await deps.record({ triage });
    await deps.count(`triage_${triage.decision}`);
    await deps.noteDecision?.(triage);
    return triage;
  }

  /** The contract of a run no longer held for its paths: the mark is cleared, once. */
  async function unheld(triage: FactoryTriage): Promise<FactoryTriage> {
    if (!triage.heldForPaths) return triage;
    const { heldForPaths: _held, ...rest } = triage;
    current = rest;
    await deps.record({ triage: rest });
    return rest;
  }

  /** Triage gave nothing usable: the run goes on without a contract, or with its earlier one. */
  async function degrade(threadId: string, why: string): Promise<ActionResult> {
    log.warn('Issue factory triage gave no contract', {
      namespace: 'factory',
      runId: scope.runId,
      threadId,
      reason: why,
    });
    if (earlier) return goOn(await unheld(earlier));
    return goOn(await keep({ decision: 'none', at: new Date().toISOString(), threadId }));
  }

  /** Ask on the issue and park the run there. Not ok: the flow stops here. */
  async function askOnIssue(
    decision: 'needs_info' | 'too_big' | ClosingDecision,
    items: readonly string[],
    threadId: string,
  ): Promise<ActionResult> {
    const shown = publicItems(items);
    const kind = PARKED_COMMENT[decision];
    warnIfFailed(
      scope,
      await deps.comment(triageComment(kind, items)),
      'Issue factory could not post the triage comment',
    );
    // The baseline a later change is compared with is GitHub's own time of the
    // issue after this comment, so neither the comment nor a clock difference
    // between the server and GitHub looks like an answer.
    const at = (await deps.issueUpdatedAt?.()) ?? new Date().toISOString();
    current = { decision, at, threadId, items: shown };
    await deps.record({ state: 'needs_info', failureReason: NEEDS_INFO_REASON, triage: current });
    await deps.count(`triage_${decision}`);
    return {
      ok: false,
      error: `${PARKED_ERROR[decision]}: ${shown.join(' / ')}`,
      metadata: { outcome: 'needs_info', decision },
    };
  }

  /**
   * Open the parts as issues and end the run (the factory's `split` setting).
   * The issues opened so far are recorded after each one, so a resumed run
   * answering from the same thread does not open them again. Nothing opened:
   * the split is commented and the run parks, as without the setting.
   */
  async function splitIssue(
    split: FactorySplitDeps,
    answer: TooBigAnswer,
    threadId: string,
    issue: FactoryIssueText | null,
  ): Promise<ActionResult> {
    const shown = publicItems(answer.parts);
    const existing = answer.existing;
    const at = new Date().toISOString();
    const work: SplitWork = {
      runId: scope.runId,
      parent: splitParent(scope, issue),
      parts: shown,
      opened: resumedParts(deps.stored, threadId),
      existing,
    };
    const opened = await openSplitParts(split, work, async (splitInto) => {
      current = { decision: 'too_big', at, threadId, items: shown, existing, splitInto };
      await deps.record({ triage: current });
    });
    if (opened.length === 0) return askOnIssue('too_big', withExisting(answer), threadId);

    await announceSplit(split, deps.comment, work, opened);
    current = { decision: 'too_big', at, threadId, items: shown, existing, splitInto: opened };
    await deps.record({ state: 'done', failureReason: null, triage: current });
    await deps.count('triage_too_big');
    await deps.count('triage_split');
    return {
      ok: false,
      error: `The issue was split into ${opened.map((n) => `#${n}`).join(', ')}.`,
      metadata: { outcome: 'split', decision: 'too_big', issues: opened },
    };
  }

  /**
   * Nothing is left to do for the issue (it is already done, or no change to
   * the repository would fix it): post the evidence, close the issue and end
   * the run. An issue the factory cannot close is left to a person: the run
   * parks on it with the evidence posted, like a question.
   */
  async function closeOnEvidence(
    decision: ClosingDecision,
    evidence: readonly string[],
    threadId: string,
  ): Promise<ActionResult> {
    const { reason } = CLOSING[decision];
    const closed = deps.closeIssue
      ? await deps.closeIssue(reason)
      : err('no way to close the issue');
    if (closed.isErr()) {
      log.warn('Issue factory could not close an issue triage found nothing to do for', {
        namespace: 'factory',
        runId: scope.runId,
        decision,
        error: closed.error,
      });
      return askOnIssue(decision, evidence, threadId);
    }
    const shown = publicItems(evidence);
    warnIfFailed(
      scope,
      await deps.comment(triageComment(decision, evidence)),
      'Issue factory could not post the triage comment',
    );
    current = { decision, at: new Date().toISOString(), threadId, items: shown };
    await deps.record({ state: 'done', failureReason: null, triage: current });
    await deps.count(`triage_${decision}`);
    return closedResult(decision, shown);
  }

  /** A too-large issue: open its parts when the factory splits, else ask on it. */
  async function tooBig(answer: TooBigAnswer, threadId: string): Promise<ActionResult> {
    if (answer.parts.length === 0) return coveredByExisting(answer.existing, threadId);
    const split = deps.split;
    const issue = split ? await issueText() : null;
    // A part is never split again by itself; one whose text is unreadable is not split either.
    return split && issue && !isSplitPart(issue)
      ? splitIssue(split, answer, threadId, issue)
      : askOnIssue('too_big', withExisting(answer), threadId);
  }

  /**
   * Every part of the issue is an existing issue (a tracking issue): open
   * nothing, say which issues carry the work, let the issue go and end the run.
   */
  async function coveredByExisting(
    existing: readonly number[],
    threadId: string,
  ): Promise<ActionResult> {
    warnIfFailed(
      scope,
      await deps.comment(coveredComment(existing)),
      'Issue factory could not post the triage comment',
    );
    await deps.dropLabel?.();
    current = {
      decision: 'too_big',
      at: new Date().toISOString(),
      threadId,
      items: [],
      existing: [...existing],
    };
    await deps.record({ state: 'done', failureReason: null, triage: current });
    await deps.count('triage_too_big');
    await deps.count('triage_covered');
    return {
      ok: false,
      error: `The issue is tracked by ${existing.map((n) => `#${n}`).join(', ')}; nothing was opened.`,
      metadata: { outcome: 'covered', decision: 'too_big', issues: [...existing] },
    };
  }

  /** Act on triage's valid answer. */
  async function actOn(answer: FactoryTriageResult, threadId: string): Promise<ActionResult> {
    if (answer.decision === 'needs_info') {
      return askOnIssue('needs_info', answer.questions, threadId);
    }
    if (answer.decision === 'needs_spec') {
      // Open product decisions: the flow's `spec` step parks the run for a
      // spec (openspec factory-spec-node). Nothing is posted on the issue.
      return goOn(await keep(needsSpecTriage(answer, threadId)));
    }
    if (answer.decision === 'too_big') return tooBig(answer, threadId);
    if (answer.decision === 'already_done' || answer.decision === 'not_actionable') {
      return closeOnEvidence(answer.decision, answer.evidence, threadId);
    }
    const ready: FactoryTriage = {
      decision: 'ready',
      at: new Date().toISOString(),
      threadId,
      contract: answer.contract,
    };
    return exclusive(async () => {
      const triage = await keep(ready);
      return (await heldForPaths(deps, triage)) ?? goOn(triage);
    });
  }

  /**
   * Run the triage thread (one this run already launched, else a new one):
   * the run is `triaging` once it runs, and its answer is acted on.
   */
  async function runThread(opts: TriageOpts): Promise<RoleAnswer<ActionResult>> {
    const busy = (await deps.busyPaths?.()) ?? [];
    return deps.roles.run(
      { role: 'triage', issueNumber: scope.issueNumber, issueTitle: scope.issueTitle },
      {
        read: {
          schema: triageResultSchemaFor(deps.specStep ?? false),
          reemit: true,
          who: 'the triage agent',
        },
        signal: deps.signal,
        // The thread of a superseded answer is never this attempt's.
        adopt: { since: deps.since, except: supersededThread },
        request: () =>
          triageRequest(deps, opts, {
            busyPaths: busy.flatMap((other) => other.paths),
            issueText,
            afterMerge: earlier !== null,
          }),
        // A triage agent is running: the run is in flight and holds its slot.
        started: async () => {
          await deps.record({ state: 'triaging' });
        },
        checkpoint: (at) => (at !== 'launched' && deps.signal.aborted ? 'stopped' : null),
        settle: (answer, threadId) => actOn(answer, threadId),
      },
    );
  }

  /** The step's result from how the triage thread went. */
  async function resultOf(answer: RoleAnswer<ActionResult>): Promise<ActionResult> {
    switch (answer.kind) {
      case 'settled':
        return answer.value;
      case 'not-started':
        // Nothing ran (the runner is unreachable, say): go on without a
        // contract this time, and remember nothing, so a later attempt of the
        // run triages again. A run back from a path hold keeps the contract it had.
        log.warn('Issue factory triage could not start', {
          namespace: 'factory',
          runId: scope.runId,
          error: answer.error,
        });
        return goOn(earlier ? await unheld(earlier) : noContract());
      case 'ended':
        // The limit says nothing about the issue: never go on without a contract for it.
        if (await cutByLimit(deps, answer.threadId)) return CUT_BY_LIMIT;
        return degrade(answer.threadId, `its thread ended ${answer.status}`);
      case 'no-answer':
        return degrade(answer.threadId, answer.reason);
      case 'stopped':
      case 'discarded':
        return STOPPED;
    }
  }

  // A run that already has its answer waits for its paths, or goes on. Null:
  // the files it waited for changed under its contract, so triage runs again.
  async function replay(decided: FactoryTriage): Promise<ActionResult | null> {
    if (decided.decision === 'ready') await deps.record({ state: 'triaging' });
    const settled = await exclusive(async () => {
      const held = await heldForPaths(deps, decided);
      if (held) return held;
      if (await changedWhileHeld(deps, decided)) return null;
      return goOn(await unheld(decided));
    });
    if (settled) return settled;
    earlier = decided;
    supersededThread = decided.threadId;
    current = null;
    await deps.count('triage_again_after_hold');
    return null;
  }

  return {
    /** What the run knows of its triage now. */
    current: (): FactoryTriage | null => current,

    /** The `triage` step. */
    async triage(opts: TriageOpts): Promise<ActionResult> {
      // Already decided (a resumed run, or one back from a path hold): not triaged twice.
      // A stored `needs_spec` answer is not asked again: the `spec` step reads it.
      if (current?.decision === 'needs_spec') return goOn(current);
      if (current?.decision === 'none' && (await unfinishedTriage(deps, current))) {
        supersededThread = current.threadId;
        current = null;
      }
      if (current?.decision === 'ready' || current?.decision === 'none') {
        const settled = await replay(current);
        if (settled) return settled;
      }
      return resultOf(await runThread(opts));
    },
  };
}

/**
 * States in which a run is changing files: its likely paths are taken. A run
 * waiting in the queue holds none; one in triage holds its paths once triage
 * gave it a contract (`triaging` with a `ready` answer, see `busyPathsOf`).
 */
const WORKING_ON_PATHS: ReadonlySet<string> = new Set([
  'working',
  'pr_open',
  'waiting_ci',
  'fixing',
  'reviewing',
  'merging',
]);

/**
 * How long a run parked for a member's approval keeps its paths (openspec
 * factory-merge-fewer-bounces, D6): an approval nobody gives must not block
 * its files for good.
 */
const APPROVAL_PATH_HOLD_MS = 12 * 60 * 60 * 1000;

/** A run as `busyPathsOf` reads it. */
export interface PathHolder {
  id: string;
  issueNumber: number | null;
  state: string;
  triage: FactoryTriage | null;
  stackedOn?: { runId: string } | null;
  failureReason?: string | null;
  prUrl?: string | null;
  completedAt?: string | null;
}

/** Likely paths taken by a run, by its issue; `awaitingApproval` when it is parked for one. */
export interface BusyPaths {
  issue: number;
  paths: string[];
  awaitingApproval?: true;
}

/** Parked for a member's approval of its high-risk pull request, for less than the hold. */
function awaitsApprovalAt(run: PathHolder, now: number): boolean {
  if (run.state !== 'waiting_human' || run.failureReason !== HIGH_RISK_HOLD || !run.prUrl) {
    return false;
  }
  const parked = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  return Number.isFinite(parked) && now - parked < APPROVAL_PATH_HOLD_MS;
}

/** The likely paths of the runs in progress other than `exceptRunId`, by issue. */
export function busyPathsOf(
  runs: ReadonlyArray<PathHolder>,
  exceptRunId: string,
  /**
   * The run `exceptRunId` is stacked on (D10): it builds on that run's branch
   * on purpose, so sharing its files is the point and its paths do not count.
   */
  stackedOnRunId: string | null = null,
  /**
   * Present when the factory keeps the paths of a run parked for a member's
   * approval (its `holdPathsAwaitingApproval` setting): the time to measure
   * the hold from.
   */
  approvalHold: { now: number } | null = null,
  /**
   * Set when the run waiting for these paths stacks (`dependencies: stack`,
   * openspec factory-stack-on-path-overlap D2): a run parked for a person with
   * its pull request open still holds its paths, so the run overlapping it
   * stacks on it instead of starting from the base without its changes.
   */
  openPullRequests = false,
): BusyPaths[] {
  return runs.flatMap((run): BusyPaths[] => {
    // Neither way round: a blocker is not held by the runs stacked on it
    // either, since they wait for it to merge (holding it would deadlock).
    if (run.id === stackedOnRunId || run.stackedOn?.runId === exceptRunId) return [];
    // A run without an issue has no triage contract, so no likely paths.
    if (run.issueNumber === null || run.id === exceptRunId) return [];
    const held = pathsTakenBy(run, approvalHold, openPullRequests);
    return held ? [{ issue: run.issueNumber, ...held }] : [];
  });
}

/**
 * The paths `run` takes: while it changes files, while it waits for an
 * approval the factory holds them for, or, for a run that stacks, while it is
 * parked with its pull request open.
 */
function pathsTakenBy(
  run: PathHolder,
  approvalHold: { now: number } | null,
  openPullRequests: boolean,
): Omit<BusyPaths, 'issue'> | null {
  const awaitingApproval = approvalHold !== null && awaitsApprovalAt(run, approvalHold.now);
  const parkedOpen = openPullRequests && run.state === 'waiting_human' && !!run.prUrl;
  if (!takesPaths(run.state) && !awaitingApproval && !parkedOpen) return null;
  const paths = readyPathsOf(run.triage);
  if (paths.length === 0) return null;
  return awaitingApproval ? { paths, awaitingApproval } : { paths };
}

/**
 * Whether every one of `blockers` holds its paths only because it waits for a
 * member's approval: what the run waiting for them is told.
 */
export function allAwaitApproval(blockers: readonly number[], busy: readonly BusyPaths[]): boolean {
  return (
    blockers.length > 0 &&
    blockers.every((issue) =>
      busy.some((other) => other.issue === issue && other.awaitingApproval === true),
    )
  );
}

/**
 * Triaged and going on to work: its paths are taken before it reaches
 * `working`, or a run triaged right after it would miss them.
 */
const takesPaths = (state: string): boolean => WORKING_ON_PATHS.has(state) || state === 'triaging';

/** The likely paths of a `ready` triage; none for any other answer. */
function readyPathsOf(triage: FactoryTriage | null): string[] {
  return triage?.decision === 'ready' ? (triage.contract?.likelyPaths ?? []) : [];
}

/**
 * Whether a `needs_info` run should be triaged again: its issue changed after
 * triage asked (an edit or a comment moves GitHub's `updated_at`).
 */
export function issueChangedSince(triage: FactoryTriage | null, updatedAt: string | undefined) {
  // An approved spec is the team's decision: an issue edit does not discard it.
  if (!triage || !updatedAt || triage.fromSpec) return false;
  const changed = Date.parse(updatedAt);
  const asked = Date.parse(triage.at);
  return Number.isFinite(changed) && Number.isFinite(asked) && changed > asked;
}
