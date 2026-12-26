/**
 * The answers the issue factory's read-only agents end with (one json block
 * each), told apart by their shape, and what the conversation's card shows of
 * each one instead of the json.
 */
import {
  factorySentinelResultSchema,
  factorySpecResultSchema,
  factoryTriageResultSchema,
  userStoryLine,
  type FactoryContract,
  type FactoryOpenDecision,
  type FactoryReviewFinding,
  type FactorySentinelResult,
  type FactorySpec,
  type FactorySpecResult,
  type FactoryTriage,
  type FactoryTriageResult,
} from '@funny/shared/contracts/factory';
import {
  laneFinishAnalysisSchema,
  prCommentTriageResultSchema,
  scorerOutputSchema,
  type LaneFinishAnalysis,
  type PrCommentTriageResult,
  type ScorerOutput,
} from '@funny/shared/contracts/factory-role-answers';
import { parseStoredJson } from '@funny/shared/json-validation';
import type { TFunction } from 'i18next';

export type FactoryAnswer =
  | { role: 'triage'; result: FactoryTriageResult }
  | { role: 'spec'; result: FactorySpecResult }
  | { role: 'sentinel'; result: FactorySentinelResult }
  | { role: 'comments'; result: PrCommentTriageResult }
  | { role: 'lane-finish'; result: LaneFinishAnalysis }
  | { role: 'scorer'; result: ScorerOutput };

/** How each answer is read. Strict where the shape alone says little about its author. */
const READERS: ReadonlyArray<{ hint: RegExp; read: (source: string) => FactoryAnswer | null }> = [
  {
    hint: /"decision"/,
    read: (source) => {
      const parsed = parseStoredJson(factoryTriageResultSchema, source, 'triage answer');
      return parsed.ok ? { role: 'triage', result: parsed.value } : null;
    },
  },
  {
    hint: /"decision"/,
    read: (source) => {
      const parsed = parseStoredJson(factorySentinelResultSchema, source, 'sentinel answer');
      return parsed.ok ? { role: 'sentinel', result: parsed.value } : null;
    },
  },
  {
    hint: /"comments"/,
    read: (source) => {
      const parsed = parseStoredJson(prCommentTriageResultSchema, source, 'comments answer');
      return parsed.ok && parsed.value.comments.length > 0
        ? { role: 'comments', result: parsed.value }
        : null;
    },
  },
  {
    hint: /"status"/,
    read: (source) => {
      const parsed = parseStoredJson(factorySpecResultSchema, source, 'spec answer');
      return parsed.ok ? { role: 'spec', result: parsed.value } : null;
    },
  },
  {
    hint: /"blastRadius"/,
    read: (source) => {
      const parsed = parseStoredJson(laneFinishAnalysisSchema, source, 'lane analysis');
      return parsed.ok ? { role: 'lane-finish', result: parsed.value } : null;
    },
  },
  {
    hint: /"rationale"/,
    read: (source) => {
      const parsed = parseStoredJson(scorerOutputSchema.strict(), source, 'scorer answer');
      return parsed.ok ? { role: 'scorer', result: parsed.value } : null;
    },
  },
];

/** The factory answer a json block holds, or null for any other block. */
export function factoryAnswerOf(source: string): FactoryAnswer | null {
  for (const { hint, read } of READERS) {
    const answer = hint.test(source) ? read(source) : null;
    if (answer) return answer;
  }
  return null;
}

export interface AnswerSection {
  id: string;
  title: string;
  /** A word before the title: what was decided about it. */
  chip?: string;
  /** How many items it lists. */
  count?: number;
  /** Markdown; without it the section is only its title. */
  body?: string;
  open?: boolean;
}

export interface AnswerView {
  title: string;
  /** `attention`: a person has something to answer or look at. */
  tone: 'done' | 'attention';
  chips: string[];
  /** Markdown under the title. */
  body?: string;
  sections: AnswerSection[];
  findings: FactoryReviewFinding[];
}

const markdownList = (items: readonly string[], ordered = false) =>
  items
    .map((item, index) => {
      const marker = ordered ? `${index + 1}. ` : '- ';
      return marker + item.replaceAll('\n', `\n${' '.repeat(marker.length)}`);
    })
    .join('\n');

/** Text as it is, for Markdown an agent writes. */
const asWritten = (text: string) => text;

const code = (text: string) => (text.includes('`') ? markdownLiteral(text) : `\`${text}\``);

/**
 * Text that Markdown shows exactly as written. For what a member approves:
 * rendered as Markdown, a comment or a link's address would not be seen.
 */
function markdownLiteral(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/[!-/:-@[-`{-~]/g, '\\$&'))
    .join('  \n');
}

type SectionName =
  | 'criteria'
  | 'risks'
  | 'paths'
  | 'lintRules'
  | 'questions'
  | 'decisions'
  | 'taken'
  | 'findings'
  | 'parts'
  | 'existing'
  | 'evidence'
  | 'problem'
  | 'solution'
  | 'stories'
  | 'implementation'
  | 'seams'
  | 'modules'
  | 'priorArt'
  | 'outOfScope'
  | 'notes'
  | 'validation';

/** A section that lists items; none when there is nothing to list. */
function listSection(
  t: TFunction,
  id: SectionName,
  items: readonly string[] | undefined,
  { open = false, ordered = false } = {},
): AnswerSection[] {
  if (!items || items.length === 0) return [];
  const title = t(`factoryAnswer.section.${id}`);
  return [{ id, title, count: items.length, body: markdownList(items, ordered), open }];
}

/** Numbered as the reviewer names them: the first criterion is `C1`. */
function contractSections(
  t: TFunction,
  contract: FactoryContract,
  open: boolean,
  write = asWritten,
): AnswerSection[] {
  return [
    ...listSection(t, 'criteria', contract.acceptanceCriteria.map(write), { open, ordered: true }),
    ...listSection(t, 'risks', contract.riskHints.map(write), { open }),
    ...listSection(t, 'paths', contract.likelyPaths.map(code)),
    ...listSection(t, 'lintRules', contract.lintRules?.map(code)),
  ];
}

const openDecisions = (decisions: readonly FactoryOpenDecision[]) =>
  decisions.map(({ question, options }) =>
    options.length > 0 ? `${question}\n${markdownList(options)}` : question,
  );

function triageSections(t: TFunction, result: FactoryTriageResult): AnswerSection[] {
  const open = true;
  switch (result.decision) {
    case 'ready':
      return contractSections(t, result.contract, open);
    case 'needs_info':
      return listSection(t, 'questions', result.questions, { open });
    case 'needs_spec':
      return [
        ...listSection(t, 'decisions', openDecisions(result.decisions), { open }),
        ...listSection(t, 'findings', result.findings),
      ];
    case 'too_big':
      return [
        ...listSection(t, 'parts', result.parts, { open }),
        ...listSection(
          t,
          'existing',
          result.existing.map((number) => `#${number}`),
          { open },
        ),
      ];
    case 'already_done':
    case 'not_actionable':
      return listSection(t, 'evidence', result.evidence, { open });
  }
}

function triageChips(t: TFunction, result: FactoryTriageResult): string[] {
  if (result.decision !== 'ready') return [];
  const { changeKind, lintCleanup } = result.contract;
  return [
    ...(changeKind ? [t(`factoryAnswer.kind.${changeKind}`)] : []),
    ...(lintCleanup ? [t('factoryAnswer.lintCleanup')] : []),
  ];
}

function specSections(t: TFunction, spec: FactorySpec, write = asWritten): AnswerSection[] {
  const text = (id: SectionName, body: string): AnswerSection => ({
    id,
    title: t(`factoryAnswer.section.${id}`),
    body: write(body),
    open: true,
  });
  const list = (id: SectionName, items: readonly string[], options?: { ordered: boolean }) =>
    listSection(t, id, items.map(write), options);
  return [
    text('problem', spec.problem),
    text('solution', spec.solution),
    ...list(
      'stories',
      // `userStoryLine` numbers a story; the list does it here.
      spec.userStories.map((story) => userStoryLine(story, 1).replace(/^1\. /, '')),
      { ordered: true },
    ),
    ...list(
      'taken',
      spec.decisions.map(({ question, answer }) => `${question}\n${answer}`),
    ),
    ...list('implementation', spec.implementation),
    ...list('seams', spec.testing.seams),
    ...list('modules', spec.testing.modules),
    ...list('priorArt', spec.testing.priorArt),
    ...list('outOfScope', spec.outOfScope),
    ...list('notes', spec.notes),
    ...list('validation', spec.validation),
    ...contractSections(t, spec.contract, false, write),
  ];
}

/** A spec a member reads to approve it: every section open, its text shown as written. */
export const specApprovalSections = (t: TFunction, spec: FactorySpec): AnswerSection[] =>
  specSections(t, spec, markdownLiteral).map((section) => ({ ...section, open: true }));

/**
 * The answer triage gave, from what the run stored of it; null when it gave
 * no usable one (`none`).
 */
export function storedTriageResult(triage: FactoryTriage): FactoryTriageResult | null {
  const { decision, contract, items = [], existing = [], decisions = [], findings = [] } = triage;
  switch (decision) {
    case 'ready':
      return contract ? { decision, contract } : null;
    case 'needs_info':
      return { decision, questions: items };
    case 'needs_spec':
      return { decision, decisions, findings };
    case 'too_big':
      return { decision, parts: items, existing };
    case 'already_done':
    case 'not_actionable':
      return { decision, evidence: items };
    case 'none':
      return null;
  }
}

function commentSection(
  t: TFunction,
  comment: PrCommentTriageResult['comments'][number],
): AnswerSection {
  const { id, decision, reply, title, change, parts = [] } = comment;
  const from = (issue: number | undefined) => (issue ? ` (#${issue})` : '');
  const changes = [
    ...(change ? [`${change}${from(comment.issue)}`] : []),
    ...parts.map(
      (part) => `${part.title ? `**${part.title}**: ` : ''}${part.change}${from(part.issue)}`,
    ),
  ];
  const body = [
    title && reply,
    changes.length > 0 && `${t('factoryAnswer.changeTo')}:\n\n${markdownList(changes)}`,
  ].filter(Boolean);
  return {
    id,
    chip: t(`factoryAnswer.decision.${decision}`),
    title: title || reply || t('factoryAnswer.noReply'),
    body: body.join('\n\n') || undefined,
  };
}

/** What the card of an answer shows. */
export function factoryAnswerView(t: TFunction, answer: FactoryAnswer): AnswerView {
  const view = { tone: 'done' as const, chips: [], sections: [], findings: [] };
  switch (answer.role) {
    case 'triage': {
      const { result } = answer;
      return {
        ...view,
        title: t(`factoryAnswer.triage.${result.decision}`),
        // Every other decision may leave the run waiting for a person.
        tone: result.decision === 'ready' ? 'done' : 'attention',
        chips: triageChips(t, result),
        sections: triageSections(t, result),
      };
    }
    case 'spec': {
      const { result } = answer;
      return {
        ...view,
        title: t(`factoryAnswer.spec.${result.status}`),
        tone: 'attention',
        sections:
          result.status === 'draft'
            ? specSections(t, result.spec)
            : listSection(t, 'questions', openDecisions(result.questions), { open: true }),
      };
    }
    case 'sentinel': {
      const { result } = answer;
      return {
        ...view,
        title:
          result.decision === 'revert'
            ? t('factoryAnswer.sentinel.revert', { number: result.culprit })
            : t(`factoryAnswer.sentinel.${result.decision}`),
        tone: result.decision === 'unrelated' ? 'done' : 'attention',
        body: result.reason,
      };
    }
    case 'comments':
      return {
        ...view,
        title: t('factoryAnswer.comments'),
        sections: answer.result.comments.map((comment) => commentSection(t, comment)),
      };
    case 'lane-finish': {
      const { summary, door, doorReason, blastRadius, risks, findings } = answer.result;
      return {
        ...view,
        title: t('factoryAnswer.laneFinish'),
        chips: [t(`factoryAnswer.door.${door}`), t(`factoryAnswer.blast.${blastRadius}`)],
        body: `${doorReason}\n\n${summary}`,
        sections: listSection(
          t,
          'risks',
          risks.map(({ area, risk }) => `**${area}**: ${risk}`),
          { open: true },
        ),
        findings,
      };
    }
    case 'scorer':
      return {
        ...view,
        title: t('factoryAnswer.scorer', { label: answer.result.label }),
        body: answer.result.rationale,
      };
  }
}
