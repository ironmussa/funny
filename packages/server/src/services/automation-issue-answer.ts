/**
 * What an automation's agent proposes for its findings, and the text of the
 * issues opened from it (openspec repo-automations, D6 and D7). Pure: the
 * issues are opened by `automation-issues.ts`.
 *
 * @domain subdomain: Automation
 * @domain type: domain-service
 * @domain layer: domain
 */

import type { Automation } from '@funny/shared';
import { automationIssues, type AutomationIssues } from '@funny/shared/contracts/automations';
import { parseStoredJson } from '@funny/shared/json-validation';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { parseRoleResult, reemitPrompt } from './factory/role-runner/index.js';

/** The most issues one run opens, in any mode. */
export const ISSUES_PER_RUN = 10;

/** GitHub takes 65,536 characters; funny's own lines need some of them. */
const MAX_BODY_CHARS = 60_000;

const findingIds = z.array(z.string().min(1).max(100)).min(1);

const issueAnswer = z.object({
  issues: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(256),
        body: z.string().trim().min(1).max(MAX_BODY_CHARS),
        findings: findingIds,
      }),
    )
    .default([]),
  dismissed: z
    .array(z.object({ finding: z.string().min(1).max(100), reason: z.string().trim().min(1) }))
    .default([]),
});

export type IssueAnswer = z.output<typeof issueAnswer>;
export type ProposedIssue = IssueAnswer['issues'][number];

/** The issue settings stored on an automation: none, some, or a text that is not. */
export function storedIssues(raw: string | null): Result<AutomationIssues | null, string> {
  if (raw === null) return ok(null);
  const parsed = parseStoredJson(automationIssues, raw, 'issues');
  return parsed.ok ? ok(parsed.value) : err(parsed.error);
}

/** How a finding is named to the agent, and in an issue's marker. */
export const findingId = (key: string): string => key.slice(0, 12);

/** Bodies quote code, whose backslashes (`\303`, `\d`) are not valid JSON as they are. */
const BACKSLASH_RULE =
  'Inside a JSON string write every backslash twice (`\\\\`) and every line break as `\\n`.';

/** What the agent is told when its answer could not be read. */
export const answerAgainPrompt = (problem: string): string =>
  `${reemitPrompt(problem)}\n${BACKSLASH_RULE}`;

/** What the agent of a run that opens issues is told to answer. */
export function issueInstruction(room: number): string {
  return [
    `Each item starts with its id in brackets. Do not open issues yourself: propose them, and funny opens them. The task above decides what one issue covers: when it asks for an issue per item, file, module or the like, propose each one apart. When it does not say, one issue may cover several items that one change fixes. Propose at most ${room}: when there are more, propose the first ${room} and leave the other items out of your answer, never join them to fit. Dismiss an item only when it is a false positive or needs no work: it is not shown again. An item you leave out comes back in a later run.`,
    'End your last message with ONE fenced json block in this format, and nothing after it:',
    '```json\n{"issues":[{"title":"…","body":"…","findings":["<id>"]}],"dismissed":[{"finding":"<id>","reason":"…"}]}\n```',
    BACKSLASH_RULE,
    'Write each body in Markdown for someone who has not seen the check: what is wrong, where, and how to know it is fixed.',
  ].join('\n\n');
}

/** The agent's answer about the findings it was `given` (their ids), or what is wrong with it. */
export function parseIssueAnswer(
  reply: string | null,
  given: ReadonlySet<string>,
): Result<IssueAnswer, string> {
  return parseRoleResult(issueAnswer, reply).andThen((answer) => {
    const named = [
      ...answer.issues.flatMap((issue) => issue.findings),
      ...answer.dismissed.map(({ finding }) => finding),
    ];
    if (named.length === 0) return err('it decides nothing about the findings');
    const unknown = named.find((id) => !given.has(id));
    if (unknown !== undefined) return err(`it names a finding it was not given (${unknown})`);
    const twice = named.find((id, index) => named.indexOf(id) !== index);
    if (twice !== undefined) return err(`it names a finding twice (${twice})`);
    return ok(answer);
  });
}

/** Fenced blocks and inline code, where GitHub reads no mention. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;

/**
 * An agent's text as it goes into an issue: it notifies nobody, and carries no
 * hidden comment that could pass for one of funny's markers.
 */
export function harmlessText(text: string): string {
  return text
    .replaceAll('<!--', '&lt;!--')
    .split(CODE)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/@(?=[A-Za-z0-9])/g, '@\u200B')))
    .join('');
}

/** The start of the hidden line of every issue opened for this automation's findings. */
export const issueMarkerPrefix = (automationId: string): string =>
  `<!-- funny:automation-issue ${automationId} `;

export const issueMarker = (automationId: string, ids: readonly string[]): string =>
  `${issueMarkerPrefix(automationId)}${ids.join(',')} -->`;

/** The findings an issue was opened for, from its marker. */
export function markedFindings(automationId: string, body: string): string[] {
  const [, rest] = body.split(issueMarkerPrefix(automationId));
  return rest?.split(' -->')[0]?.split(',') ?? [];
}

/** The hidden line of an automation's permanent issue. */
export const permanentMarker = (automationId: string): string =>
  `<!-- funny:automation-parent ${automationId} -->`;

/** The text of an issue funny opens: the hidden `marker` goes last. */
export interface IssueText {
  title: string;
  text: string;
  marker: string;
}

/** The issue every grouped one of an automation hangs from. */
export function permanentIssueText(automation: Pick<Automation, 'id' | 'name'>): IssueText {
  return {
    title: harmlessText(`Automation: ${automation.name}`).slice(0, 256),
    text: [
      `The issues that the automation "${harmlessText(automation.name)}" opens are sub-issues of this one.`,
      'The work is in them: the issue factory does not take this issue. If it is closed, funny opens it again with the next finding.',
    ].join('\n\n'),
    marker: permanentMarker(automation.id),
  };
}
