import { expect, test } from 'bun:test';

import { unwrappedPrompt } from '@/components/automation-settings/prompt-text';

test('the lines of a paragraph are joined, also before a code span', () => {
  expect(unwrappedPrompt('Read the\nfile with\n`rg` first.\n')).toBe(
    'Read the file with `rg` first.',
  );
});

test('paragraphs, titles, lists and fences keep their lines', () => {
  const prompt = '# Title\n\nFirst.\n\n- one\n- two\n\n1. a\n2. b\n\n```\nrun one\nrun two\n```';
  expect(unwrappedPrompt(prompt)).toBe(prompt);
});

test('a list item broken in two is one line', () => {
  expect(unwrappedPrompt('- one that\n  goes on\n- two')).toBe('- one that goes on\n- two');
});
