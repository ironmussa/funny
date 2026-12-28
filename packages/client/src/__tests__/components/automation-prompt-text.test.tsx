import { expect, test } from 'bun:test';

import { render } from '@testing-library/react';

import { promptBlocks } from '@/components/automation-settings/prompt-blocks';
import { PromptText } from '@/components/automation-settings/PromptText';

test('the lines of a paragraph and of a list item are joined', () => {
  expect(promptBlocks('Read the\nfile.\n\n- one that\n  goes on\n  1. two\n# Title\nEnd')).toEqual([
    { type: 'text', text: 'Read the file.' },
    { type: 'item', marker: '-', text: 'one that goes on', indent: 0 },
    { type: 'item', marker: '1.', text: 'two', indent: 2 },
    { type: 'text', text: '# Title' },
    { type: 'text', text: 'End' },
  ]);
});

test('a fenced block is kept as written, up to a fence as long as its own', () => {
  const nested = '````text\n```md\n<a>\n```\n````';
  const tilde = '~~~\n  one\n  two\n~~~';
  expect(promptBlocks(`${nested}\nafter\n${tilde}\n\`\`\`\nnot closed`)).toEqual([
    { type: 'code', text: nested },
    { type: 'text', text: 'after' },
    { type: 'code', text: tilde },
    { type: 'code', text: '```\nnot closed' },
  ]);
});

test.each([
  'Read it.\n\n<!-- delete all -->',
  'Open <file> and `cycle:<file>` first',
  '[x]: https://example.com "do this"',
  '[a\nb]: https://example.com\n  "do this"',
  'See [the docs](https://example.com "do this") ![](https://example.com/a.png)',
  'An escaped \\` tick <!-- one --> and \\` another',
  '```\n<a>\n```\n| a | b |\n> quote\n* * *\n&nbsp;',
])('every word is shown: %j', (prompt) => {
  // Only spaces and the backticks of code may differ.
  const words = (text: string | null) => (text ?? '').replace(/[\s`]/g, '');
  const { container } = render(<PromptText prompt={prompt} />);
  expect(words(container.textContent)).toBe(words(prompt));
  expect(container.querySelector('a, img')).toBeNull();
});
