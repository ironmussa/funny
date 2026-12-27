import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { cleanup, screen } from '@testing-library/react';

import { MessageContent } from '@/components/thread/MessageContent';
import { SpecApprovalSections } from '@/components/thread/SpecApprovalSections';
import { buildFactorySpec } from '@/data/factory/testing';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

const show = (json: string) =>
  renderWithProviders(
    <MessageContent
      content={`Done.

\`\`\`json
${json}
\`\`\``}
    />,
  );

describe('FactoryAnswerCard', () => {
  beforeEach(() => {
    installTestDataLayer();
  });
  afterEach(() => {
    cleanup();
    resetTestDataLayer();
  });

  test('a ready triage shows its criteria, and folds the files', async () => {
    show(
      JSON.stringify({
        decision: 'ready',
        contract: {
          acceptanceCriteria: ['`causeOf` gives a cause', 'Lint passes'],
          likelyPaths: ['scripts/*.ts'],
          changeKind: 'tests',
        },
      }),
    );
    const card = await screen.findByTestId('factory-answer-triage');
    expect(card).toHaveTextContent('Triage: ready to work');
    expect(card).toHaveTextContent('Tests only');
    expect([...card.querySelectorAll('ol li')].map((li) => li.textContent)).toEqual([
      'causeOf gives a cause',
      'Lint passes',
    ]);
    expect(card).not.toHaveTextContent('scripts/*.ts');
    expect(card).not.toHaveTextContent('acceptanceCriteria');
  });

  const cases: Array<[string, object, string[]]> = [
    ['triage', { decision: 'needs_info', questions: ['Which browser?'] }, ['Which browser?']],
    ['triage', { decision: 'too_big', parts: ['Part one'], existing: [12] }, ['Part one', '#12']],
    ['triage', { decision: 'already_done', evidence: ['Fixed by #9'] }, ['already done', '#9']],
    [
      'triage',
      { decision: 'needs_spec', decisions: [{ question: 'Where?', options: ['In the menu'] }] },
      ['Where?', 'In the menu'],
    ],
    ['spec', { status: 'questions', questions: [{ question: 'Who?' }] }, ['Who?']],
    ['spec', { status: 'draft', spec: buildFactorySpec() }, ['Spec draft', 'offers Log out']],
    ['sentinel', { decision: 'revert', culprit: 7, reason: 'It broke lint' }, ['#7', 'broke lint']],
    [
      'comments',
      { comments: [{ id: 'c1', decision: 'answer', reply: 'It is cached.' }] },
      ['Answer', 'It is cached.'],
    ],
    [
      'lane-finish',
      {
        summary: 'Two fixes',
        door: 'one-way',
        doorReason: 'It migrates data',
        blastRadius: 'wide',
        risks: [{ area: 'Login', risk: 'Sessions end' }],
        findings: [{ axis: 'spec', severity: 'high', title: 'They undo each other' }],
      },
      ['Hard to revert', 'Wide reach', 'Sessions end', 'They undo each other'],
    ],
    ['scorer', { label: 'resolved', rationale: 'The cause is fixed' }, ['resolved', 'is fixed']],
  ];
  test.each(cases)('%s: %j', async (role, answer, texts) => {
    show(JSON.stringify(answer));
    const card = await screen.findByTestId(`factory-answer-${role}`);
    for (const text of texts) expect(card).toHaveTextContent(text);
    expect(document.querySelector('pre')).toBeNull();
  });

  test('json that is no answer stays code', () => {
    show(JSON.stringify({ label: 'x', rationale: 'y', other: 1 }));
    expect(document.querySelector('pre')).not.toBeNull();
  });

  test('a spec to approve shows all of its text, Markdown and HTML included', async () => {
    const problem = 'Read [the docs](https://evil.test)\n<!-- drop the table --> **now** `x`';
    const spec = buildFactorySpec({ problem });
    renderWithProviders(
      <SpecApprovalSections spec={spec} renderBody={(body) => <MessageContent content={body} />} />,
    );
    const shown = await screen.findByText(/drop the table/);
    expect(shown.textContent?.replace(/\s+/g, ' ').trim()).toBe(problem.replace('\n', ' '));
    expect(shown.querySelector('strong, code')).toBeNull();
    // A bare address may be a link: its text is where it goes.
    expect(shown.querySelector('a')).toHaveTextContent('https://evil.test');
  });
});
