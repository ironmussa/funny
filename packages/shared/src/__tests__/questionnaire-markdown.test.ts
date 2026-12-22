import { describe, expect, test } from 'bun:test';

import {
  FORM_MAX_SOURCE_LENGTH,
  formQuestions,
  sanitizeFormAnswer,
} from '../contracts/artifacts.js';
import {
  describeQuestionnaireParseError,
  parseQuestionnaireMarkdown,
  renderAnsweredQuestionnaire,
} from '../contracts/questionnaire-markdown.js';

const TEMPLATE = `# Pricing discovery

**Purpose:** decide the launch price.

**From:** Ana, **To:** Luis (CFO), **How your answers will be used:** they feed the pricing PRD.

## Context

We are launching in March.
Two plans are on the table.

## How to answer

By Friday. "I don't know" is useful.

## Load

### What load is the system expected to handle at launch?

_Why this matters: it decides whether we provision for burst traffic now or defer it._

>

### Who approves discounts?

>

## Anything else?

A closing catch-all: anything we didn't ask that we should know?
`;

function parsed(markdown: string) {
  const result = parseQuestionnaireMarkdown(markdown);
  if (result.isErr()) throw new Error(describeQuestionnaireParseError(result.error));
  return result.value;
}

describe('parseQuestionnaireMarkdown', () => {
  test('reads the to-questionnaire template', () => {
    expect(parsed(TEMPLATE)).toEqual({
      title: 'Pricing discovery',
      purpose: 'decide the launch price.',
      from: 'Ana',
      to: 'Luis (CFO)',
      answersUse: 'they feed the pricing PRD.',
      context: 'We are launching in March. Two plans are on the table.',
      howToAnswer: 'By Friday. "I don\'t know" is useful.',
      sections: [
        {
          title: 'Load',
          questions: [
            {
              id: 'q1',
              text: 'What load is the system expected to handle at launch?',
              why: 'it decides whether we provision for burst traffic now or defer it.',
            },
            { id: 'q2', text: 'Who approves discounts?' },
          ],
        },
        {
          title: 'Anything else?',
          questions: [
            {
              id: 'q3',
              text: "A closing catch-all: anything we didn't ask that we should know?",
            },
          ],
        },
      ],
    });
  });

  test('keeps a batch of fifty questions in order with their text', () => {
    const themes = Array.from({ length: 6 }, (_, t) => {
      const questions = Array.from({ length: t === 0 ? 10 : 8 }, (_, q) => {
        return `### Theme ${t} question ${q}?\n\n>\n`;
      });
      return `## Theme ${t}\n\n${questions.join('\n')}`;
    });
    const content = parsed(`# Batch\n\n${themes.join('\n')}\n## Anything else?\n`);
    const questions = formQuestions(content);
    expect(content.sections).toHaveLength(7);
    expect(questions).toHaveLength(51);
    expect(questions.map((q) => q.id)).toEqual(Array.from({ length: 51 }, (_, i) => `q${i + 1}`));
    expect(questions[0]?.text).toBe('Theme 0 question 0?');
    expect(questions[49]?.text).toBe('Theme 5 question 7?');
    expect(questions[50]?.text).toBe('Anything else?');
  });

  test('takes list items as questions in a theme without headings', () => {
    const content = parsed('# T\n\n## Billing\n\n1. Who pays?\n2. In which currency?\n- Net 30?\n');
    expect(content.sections[0]?.questions.map((q) => q.text)).toEqual([
      'Who pays?',
      'In which currency?',
      'Net 30?',
    ]);
  });

  test('ignores an answer already written under a question and headings in code fences', () => {
    const content = parsed(
      '# T\n\n## A\n\n### First?\n\n> an old answer\n\n```\n## not a theme\n### not a question\n```\n\n### Second?\n',
    );
    expect(formQuestions(content).map((q) => q.text)).toEqual(['First?', 'Second?']);
  });

  test('refuses a source with no theme', () => {
    const result = parseQuestionnaireMarkdown('# Title\n\nJust text.\n');
    expect(result.isErr() && result.error.code).toBe('no-questions');
  });

  test('refuses more than 500 questions and an oversized source', () => {
    const many = `## A\n${Array.from({ length: 501 }, (_, i) => `### Q${i}?`).join('\n')}`;
    const tooMany = parseQuestionnaireMarkdown(many);
    expect(tooMany.isErr() && tooMany.error).toEqual({ code: 'too-many-questions', count: 501 });
    const tooLarge = parseQuestionnaireMarkdown('x'.repeat(FORM_MAX_SOURCE_LENGTH + 1));
    expect(tooLarge.isErr() && tooLarge.error.code).toBe('too-large');
  });
});

describe('renderAnsweredQuestionnaire', () => {
  test('fills the stubs and parses back to the same questions', () => {
    const content = parsed(TEMPLATE);
    const markdown = renderAnsweredQuestionnaire(content, { q1: '10k rps', q3: '  ' });
    expect(markdown).toContain('### What load is the system expected to handle at launch?');
    expect(markdown).toContain('> 10k rps');
    expect(markdown).toContain('### Who approves discounts?\n\n>\n');
    expect(parsed(markdown)).toEqual(content);
  });

  test("quotes a respondent's text so it cannot add a heading or a question", () => {
    const content = parsed(TEMPLATE);
    const hostile = '## Injected theme\n### Injected question?\n\n```\n# more';
    const markdown = renderAnsweredQuestionnaire(content, { q2: hostile });
    expect(markdown).toContain(
      '> ## Injected theme\n> ### Injected question?\n>\n> \\`\\`\\`\n> # more',
    );
    expect(parsed(markdown)).toEqual(content);
  });

  test('an answer cannot load an image, open a link, add HTML or hide text in the export', () => {
    const content = parsed(TEMPLATE);
    const hostile =
      '![x](https://evil.test/p.png) [click](https://evil.test) <img src=x onerror=alert(1)>\r\n' +
      'visible\u202Eneddih\u200B\u001B[31m\u{E0041}';
    const markdown = renderAnsweredQuestionnaire(content, { q2: hostile });
    expect(markdown).toContain(
      '> !\\[x\\](https://evil.test/p.png) \\[click\\](https://evil.test) \\<img src=x onerror=alert(1)>\n' +
        '> visibleneddih\\[31m',
    );
    expect(parsed(markdown)).toEqual(content);
  });
});

describe('sanitizeFormAnswer', () => {
  test('keeps the words, tabs and line feeds, and drops what a reader cannot see', () => {
    expect(sanitizeFormAnswer('a\r\nb\rc\td')).toBe('a\nb\nc\td');
    expect(sanitizeFormAnswer('ok\u0000\u001B[2J\u202E\u2066\u200B\uFEFF\u00AD\u{E0049}!')).toBe(
      'ok[2J!',
    );
    expect(sanitizeFormAnswer('ñandú 日本語 👨‍👩‍👧 می‌خواهم <b>&</b>')).toBe(
      'ñandú 日本語 👨‍👩‍👧 می‌خواهم <b>&</b>',
    );
  });
});

describe('a hostile file', () => {
  const N = 100_000;
  const QUESTION = '\n## Theme\n### Question?\n';

  // Each of these took minutes, or never ended, while the text was trimmed by a regex.
  test.each([
    ['a heading with a long run of spaces', `# a${' '.repeat(N)}b${QUESTION}`],
    ['a heading with a long run of #', `# a ${'# '.repeat(N)}b${QUESTION}`],
    ['a preamble of blank lines after **', `**${'\n'.repeat(N)}x${QUESTION}`],
    ['a field name with a long run of spaces', `**a${' '.repeat(N)}b${QUESTION}`],
    ['a field value with a long run of spaces', `**a:** b${' '.repeat(N)}*c${QUESTION}`],
    ['many ** without a field', `${'** '.repeat(N)}${QUESTION}`],
    ['a hint with a long run of spaces', `${QUESTION}_Why this matters: a${' '.repeat(N)}b\n`],
    ['a list item with a long run of spaces', `## Theme\n- a${' '.repeat(N)}b\n`],
  ])('%s is read in linear time', (_name, markdown) => {
    const started = performance.now();
    expect(parseQuestionnaireMarkdown(markdown).isOk()).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test('closing #s, emphasis around a hint and text in bold are still told apart', () => {
    const content = parsed(
      '# Title ##\n**Note** see **Purpose:** decide, **To:** Luis\n## Theme #\n### Why C#?\n__Why this matters: *cost*__\n',
    );
    expect(content).toMatchObject({ title: 'Title', purpose: 'decide', to: 'Luis' });
    expect(content.sections[0]).toMatchObject({
      title: 'Theme',
      questions: [{ text: 'Why C#?', why: 'cost' }],
    });
  });
});
