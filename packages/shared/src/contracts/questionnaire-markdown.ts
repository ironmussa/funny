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
  sanitizeFormAnswer,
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

// The text around a marker is trimmed with string operations, never by a second
// quantifier over the same characters: a lazy group followed by `\s*…$` retries
// every run of spaces from each of its characters (quadratic, or worse).
const HEADING_MARKER = /^(#{1,3})\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;
const WHY_MARKER = /^[_*]+\s*why this matters/i;
const FENCE = /^\s*(```|~~~)/;

const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max).trimEnd() : text;
const inline = (text: string) => text.replace(/\s+/g, ' ').trim();
const paragraph = (lines: string[]) => inline(lines.join(' '));
const isSection = (title: string, name: RegExp) => name.test(title.trim());

/** `text` without the characters of `chars` at its end. */
function trimEndOf(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

interface Heading {
  level: number;
  text: string;
}

/** The heading a line is, without its marker and its closing `#`s. */
function headingOf(line: string): Heading | null {
  const marker = HEADING_MARKER.exec(line);
  if (!marker) return null;
  const text = trimEndOf(line.slice(marker[0].length).trim(), '#');
  return { level: (marker[1] ?? '').length, text: inline(text) };
}

/** The text of a `_Why this matters: …_` line; empty when the line is not one. */
function whyOf(line: string): string {
  const marker = WHY_MARKER.exec(line);
  if (!marker) return '';
  const rest = line.slice(marker[0].length).trimStart().replace(/^:/, '').trimStart();
  return inline(trimEndOf(rest.replace(/^[_*]+/, ''), '_*'));
}

interface ScannedQuestionnaire {
  title: string;
  preamble: string[];
  sections: DraftSection[];
}

interface ScanState extends ScannedQuestionnaire {
  section: DraftSection | null;
  question: DraftQuestion | null;
}

/** A heading: `#` the title, `##` a new section, `###` a question of the open section. */
function takeHeading(state: ScanState, level: number, text: string): void {
  if (level === 1) {
    state.title ||= text;
  } else if (level === 2) {
    state.section = { title: text, body: [], questions: [] };
    state.sections.push(state.section);
    state.question = null;
  } else if (state.section && text) {
    state.question = { text };
    state.section.questions.push(state.question);
  }
}

/** Any other line goes to the preamble, the open section's body, or the open question. */
function takeLine(state: ScanState, line: string): void {
  if (!state.section) {
    state.preamble.push(line);
  } else if (!state.question) {
    state.section.body.push(line);
  } else if (!state.question.why) {
    // Under a question: the hint is kept, the answer stub and anything else is not.
    const why = whyOf(line.trim());
    if (why) state.question.why = why;
  }
}

/** Split the lines into the title, the lines before the first section, and the sections. */
function scan(markdown: string): ScannedQuestionnaire {
  const state: ScanState = { title: '', preamble: [], sections: [], section: null, question: null };
  let fenced = false;
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : headingOf(line);
    if (heading) takeHeading(state, heading.level, heading.text);
    else takeLine(state, line);
  }
  return state;
}

/** The `**Name:** value` fields before the first section, by lower-case name. */
function preambleFields(preamble: string[]): Map<string, string> {
  const fields = new Map<string, string>();
  // Between two `**`: a name that ends in its only colon, then its value.
  const parts = preamble.join('\n').split('**');
  let at = 1;
  while (at < parts.length - 1) {
    const name = (parts[at] ?? '').trim();
    const value = parts[at + 1] ?? '';
    const named = name.length > 1 && name.indexOf(':') === name.length - 1 && !name.includes('*');
    if (!named || value.includes('*')) {
      at += 1;
      continue;
    }
    fields.set(name.slice(0, -1).trim().toLowerCase(), inline(value).replace(/,$/, '').trim());
    at += 2;
  }
  return fields;
}

/** A theme's questions: its `###` headings, else its list items, else itself. */
function themeQuestions(draft: DraftSection, body: string[]): DraftQuestion[] {
  if (draft.questions.length > 0) return draft.questions;
  const items = body.flatMap((line) => {
    const item = LIST_ITEM.exec(line);
    return item?.[1] ? [{ text: inline(item[1]) }] : [];
  });
  // A theme with neither headings nor a list is one open question.
  return items.length > 0 ? items : [{ text: paragraph(body) || draft.title }];
}

interface DraftTheme {
  title: string;
  questions: DraftQuestion[];
}

interface SortedSections {
  context?: string;
  howToAnswer?: string;
  themes: DraftTheme[];
}

/** Tell the two prose sections from the themes. */
function sortSections(sections: DraftSection[]): SortedSections {
  const sorted: SortedSections = { themes: [] };
  for (const draft of sections) {
    const body = draft.body.filter((line) => line.trim() && !/^\s*>/.test(line));
    const prose = draft.questions.length === 0;
    if (prose && isSection(draft.title, /^context$/i)) {
      sorted.context = paragraph(body) || undefined;
    } else if (prose && isSection(draft.title, /^how to answer$/i)) {
      sorted.howToAnswer = paragraph(body) || undefined;
    } else if (draft.title) {
      sorted.themes.push({ title: draft.title, questions: themeQuestions(draft, body) });
    }
  }
  return sorted;
}

const OPTIONAL_FIELDS = [
  ['purpose', 'purpose', 4000],
  ['from', 'from', 300],
  ['to', 'to', 300],
  ['answersUse', 'how your answers will be used', 4000],
] as const;

function buildContent(
  title: string,
  fields: Map<string, string>,
  sorted: SortedSections,
): FormContent {
  let next = 0;
  const content: FormContent = {
    title: clip(title || 'Questionnaire', 300),
    sections: sorted.themes.map((theme) => ({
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
  for (const [key, field, max] of OPTIONAL_FIELDS) {
    const value = optional(fields.get(field), max);
    if (value) content[key] = value;
  }
  const context = optional(sorted.context, 4000);
  if (context) content.context = context;
  const howToAnswer = optional(sorted.howToAnswer, 4000);
  if (howToAnswer) content.howToAnswer = howToAnswer;
  return content;
}

/** Parse a questionnaire's Markdown into a form's content. */
export function parseQuestionnaireMarkdown(
  markdown: string,
): Result<FormContent, QuestionnaireParseError> {
  if (markdown.length > FORM_MAX_SOURCE_LENGTH) return err({ code: 'too-large' });

  const scanned = scan(markdown);
  const sorted = sortSections(scanned.sections);
  const count = sorted.themes.reduce((total, theme) => total + theme.questions.length, 0);
  if (count === 0) return err({ code: 'no-questions' });
  if (count > FORM_MAX_QUESTIONS) return err({ code: 'too-many-questions', count });

  const content = buildContent(scanned.title, preambleFields(scanned.preamble), sorted);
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

/**
 * A respondent's text as a Markdown quote. Every line is quoted, so it can
 * never start a heading or a block of the questionnaire, and the characters
 * that start a link, an image, HTML or code are escaped, so a renderer shows
 * the text as written instead of loading or linking anything.
 */
function quote(answer: string): string {
  const lines = sanitizeFormAnswer(answer).trim().split('\n');
  return lines.map((line) => (line ? `> ${line.replace(/[\\`<[\]]/g, '\\$&')}` : '>')).join('\n');
}

/** Everything above the themes. */
function renderHeader(content: FormContent): string[] {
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
  return out;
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
  const out = renderHeader(content);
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
