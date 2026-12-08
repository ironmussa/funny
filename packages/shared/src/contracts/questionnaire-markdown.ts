/**
 * The `to-questionnaire` Markdown layout ⇄ a form's content (openspec
 * form-artifacts). Deterministic: no model reads or rewrites the questions.
 *
 *   # Title
 *   **Purpose:** …
 *   **From:** …, **To:** …, **How your answers will be used:** …
 *   ## Context            one paragraph
 *   ## How to answer      one paragraph
 *   ## <Theme>            one per theme
 *   ### <Question>
 *   _Why this matters: …_
 *   >                     the answer stub
 *
 * A theme without `###` headings takes its list items as questions; one with
 * neither (the closing "Anything else?") is itself the question.
 */

import { err, ok, type Result } from 'neverthrow';

import {
  FORM_MAX_QUESTIONS,
  FORM_MAX_SOURCE_LENGTH,
  formContentSchema,
  type FormContent,
  type FormQuestion,
} from './artifacts.js';

export type QuestionnaireParseError =
  | { code: 'too-large' }
  | { code: 'no-questions' }
  | { code: 'too-many-questions'; count: number }
  | { code: 'invalid'; message: string };

export function describeQuestionnaireParseError(error: QuestionnaireParseError): string {
  switch (error.code) {
    case 'too-large':
      return `The questionnaire is longer than ${FORM_MAX_SOURCE_LENGTH} characters`;
    case 'no-questions':
      return 'The questionnaire has no questions: expected "###" headings under "##" themes';
    case 'too-many-questions':
      return `The questionnaire has ${error.count} questions; a form holds at most ${FORM_MAX_QUESTIONS}`;
    case 'invalid':
      return `The questionnaire cannot be made into a form: ${error.message}`;
  }
}

interface DraftQuestion {
  text: string;
  why?: string;
}

interface DraftSection {
  title: string;
  body: string[];
  questions: DraftQuestion[];
}

const HEADING = /^(#{1,3})\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;
const WHY = /^[_*]+\s*why this matters\s*:?\s*[_*]*\s*(.*?)\s*[_*]*$/i;
const FIELD = /\*\*\s*([^*:]+?)\s*:\s*\*\*\s*([^*]*?)\s*(?=,?\s*\*\*|$)/g;
const FENCE = /^\s*(```|~~~)/;

const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max).trimEnd() : text;
const inline = (text: string) => text.replace(/\s+/g, ' ').trim();
const paragraph = (lines: string[]) => inline(lines.join(' '));
const isSection = (title: string, name: RegExp) => name.test(title.trim());

/** Parse a questionnaire's Markdown into a form's content. */
export function parseQuestionnaireMarkdown(
  markdown: string,
): Result<FormContent, QuestionnaireParseError> {
  if (markdown.length > FORM_MAX_SOURCE_LENGTH) return err({ code: 'too-large' });

  let title = '';
  const preamble: string[] = [];
  const sections: DraftSection[] = [];
  let section: DraftSection | null = null;
  let question: DraftQuestion | null = null;
  let fenced = false;

  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading) {
      const [, hashes = '', text = ''] = heading;
      const headingText = inline(text);
      if (hashes.length === 1) {
        if (!title) title = headingText;
      } else if (hashes.length === 2) {
        section = { title: headingText, body: [], questions: [] };
        sections.push(section);
        question = null;
      } else if (section && headingText) {
        question = { text: headingText };
        section.questions.push(question);
      }
      continue;
    }
    if (!section) {
      preamble.push(line);
      continue;
    }
    if (!question) {
      section.body.push(line);
      continue;
    }
    // Under a question: the hint is kept, the answer stub and anything else is not.
    const why = WHY.exec(line.trim());
    if (why?.[1] && !question.why) question.why = inline(why[1]);
  }

  const fields = new Map<string, string>();
  for (const match of preamble.join('\n').matchAll(FIELD)) {
    const [, name = '', value = ''] = match;
    fields.set(name.toLowerCase(), inline(value).replace(/,$/, '').trim());
  }

  let context: string | undefined;
  let howToAnswer: string | undefined;
  const themes: { title: string; questions: DraftQuestion[] }[] = [];
  for (const draft of sections) {
    const body = draft.body.filter((line) => line.trim() && !/^\s*>/.test(line));
    if (draft.questions.length === 0 && isSection(draft.title, /^context$/i)) {
      context = paragraph(body) || undefined;
      continue;
    }
    if (draft.questions.length === 0 && isSection(draft.title, /^how to answer$/i)) {
      howToAnswer = paragraph(body) || undefined;
      continue;
    }
    let questions = draft.questions;
    if (questions.length === 0) {
      const items = body.flatMap((line) => {
        const item = LIST_ITEM.exec(line);
        return item?.[1] ? [{ text: inline(item[1]) }] : [];
      });
      // A theme with neither headings nor a list is one open question.
      questions = items.length > 0 ? items : [{ text: paragraph(body) || draft.title }];
    }
    if (draft.title) themes.push({ title: draft.title, questions });
  }

  const count = themes.reduce((total, theme) => total + theme.questions.length, 0);
  if (count === 0) return err({ code: 'no-questions' });
  if (count > FORM_MAX_QUESTIONS) return err({ code: 'too-many-questions', count });

  let next = 0;
  const content: FormContent = {
    title: clip(title || 'Questionnaire', 300),
    sections: themes.map((theme) => ({
      title: clip(theme.title, 300),
      questions: theme.questions.map((draft) => {
        next += 1;
        const question: FormQuestion = { id: `q${next}`, text: clip(draft.text, 2000) };
        const why = optional(draft.why, 4000);
        if (why) question.why = why;
        return question;
      }),
    })),
  };
  const purpose = optional(fields.get('purpose'), 4000);
  if (purpose) content.purpose = purpose;
  const from = optional(fields.get('from'), 300);
  if (from) content.from = from;
  const to = optional(fields.get('to'), 300);
  if (to) content.to = to;
  const answersUse = optional(fields.get('how your answers will be used'), 4000);
  if (answersUse) content.answersUse = answersUse;
  const contextText = optional(context, 4000);
  if (contextText) content.context = contextText;
  const howText = optional(howToAnswer, 4000);
  if (howText) content.howToAnswer = howText;

  const parsed = formContentSchema.safeParse(content);
  if (!parsed.success) {
    return err({ code: 'invalid', message: parsed.error.issues[0]?.message ?? 'invalid content' });
  }
  return ok(parsed.data);
}

function optional(value: string | undefined, max: number): string | undefined {
  const text = value?.trim();
  return text ? clip(text, max) : undefined;
}

/** A respondent's text as a Markdown quote: it can never start a heading or a block. */
function quote(answer: string): string {
  const lines = answer.replace(/\r\n?/g, '\n').trim().split('\n');
  return lines.map((line) => (line ? `> ${line}` : '>')).join('\n');
}

/**
 * The questionnaire's Markdown with the answers under their questions, in the
 * layout `parseQuestionnaireMarkdown` reads. An unanswered question keeps its
 * empty stub.
 */
export function renderAnsweredQuestionnaire(
  content: FormContent,
  answers: Readonly<Record<string, string>>,
): string {
  const out: string[] = [`# ${content.title}`, ''];
  if (content.purpose) out.push(`**Purpose:** ${content.purpose}`, '');
  const who = [
    content.from && `**From:** ${content.from}`,
    content.to && `**To:** ${content.to}`,
    content.answersUse && `**How your answers will be used:** ${content.answersUse}`,
  ].filter(Boolean);
  if (who.length > 0) out.push(who.join(', '), '');
  if (content.context) out.push('## Context', '', content.context, '');
  if (content.howToAnswer) out.push('## How to answer', '', content.howToAnswer, '');
  for (const section of content.sections) {
    out.push(`## ${section.title}`, '');
    for (const question of section.questions) {
      out.push(`### ${question.text}`, '');
      if (question.why) out.push(`_Why this matters: ${question.why}_`, '');
      const answer = answers[question.id]?.trim();
      out.push(answer ? quote(answer) : '>', '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}
