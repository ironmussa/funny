import { describe, expect, test } from 'bun:test';

import { splitSatteriMarkdownSegments } from '@/lib/satteri-markdown-segments';

describe('splitSatteriMarkdownSegments', () => {
  test('keeps prose static while preserving visualizer, nested markdown, and images as islands', () => {
    const segments = splitSatteriMarkdownSegments(
      [
        'before',
        '',
        '```mermaid',
        'graph TD',
        '```',
        '',
        '```markdown',
        '# nested',
        '```',
        '',
        '![shot](/tmp/shot.png "Screenshot")',
        '',
        'after',
      ].join('\n'),
      (language) => language === 'mermaid',
    );

    expect(segments).toEqual([
      { type: 'html', markdown: 'before\n\n' },
      { type: 'visualizer', language: 'mermaid', source: 'graph TD\n' },
      { type: 'html', markdown: '\n' },
      { type: 'nested-markdown', markdown: '# nested\n' },
      { type: 'image', alt: 'shot', src: '/tmp/shot.png', title: 'Screenshot' },
      { type: 'html', markdown: '\nafter' },
    ]);
  });

  test('passes ordinary fenced code through the static Sätteri path', () => {
    const segments = splitSatteriMarkdownSegments('```ts\nconst value = 1;\n```', () => false);
    expect(segments).toEqual([{ type: 'html', markdown: '```ts\nconst value = 1;\n```' }]);
  });

  test("an automation's issue answer is an island; any other json stays code", () => {
    const answer = {
      issues: [{ title: 'Fix it', body: '```ts\nx\n```', findings: ['a'] }],
      dismissed: [{ finding: 'b', reason: 'fine' }],
    };
    const segmentsOf = (value: unknown) =>
      splitSatteriMarkdownSegments(
        `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``,
        () => false,
      ).map(({ type }) => type);

    expect(
      splitSatteriMarkdownSegments(
        `Done.\n\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``,
        () => false,
      ),
    ).toEqual([
      { type: 'html', markdown: 'Done.\n\n' },
      { type: 'issue-answer', answer },
    ]);
    expect(segmentsOf({ issues: [], dismissed: [] })).toEqual(['html']);
    expect(segmentsOf({ issues: [{ title: 'No findings', body: 'x' }] })).toEqual(['html']);
    expect(segmentsOf({ verdict: 'pass', findings: [] })).toEqual(['html']);
  });

  test('an answer whose last line break is written as \\n is an island too', () => {
    const answer = {
      issues: [{ title: 'Fix it', body: '```ts\nx\n```', findings: ['a'] }],
      dismissed: [],
    };
    expect(
      splitSatteriMarkdownSegments(
        `Done.\n\n\`\`\`json\n${JSON.stringify(answer)}\\n\`\`\``,
        () => false,
      ),
    ).toEqual([
      { type: 'html', markdown: 'Done.\n\n' },
      { type: 'issue-answer', answer },
    ]);
  });

  test("a factory reviewer's verdict is an island; an invalid one stays code", () => {
    const segmentsOf = (value: unknown) =>
      splitSatteriMarkdownSegments(`\`\`\`json\n${JSON.stringify(value)}\n\`\`\``, () => false);

    expect(segmentsOf({ sha: 'abc', verdict: 'pass' })).toEqual([
      { type: 'review-answer', answer: { sha: 'abc', verdict: 'pass', findings: [] } },
    ]);
    expect(segmentsOf({ sha: 'abc', verdict: 'maybe' })[0]?.type).toBe('html');
  });
});
