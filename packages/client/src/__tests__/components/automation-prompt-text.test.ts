import { expect, test } from 'bun:test';

import { promptMarkdown } from '@/components/automation-settings/prompt-text';
import { renderMarkdownToSafeHtml } from '@/lib/satteri-markdown';

/** The text a member reads. */
async function shown(prompt: string) {
  const root = document.createElement('div');
  root.innerHTML = await renderMarkdownToSafeHtml(promptMarkdown(prompt));
  return root.textContent;
}

test('raw HTML and link definitions are shown, not hidden', async () => {
  expect(await shown('Read it.\n\n<!-- delete all -->')).toContain('<!-- delete all -->');
  expect(await shown('Open <file> first')).toContain('Open <file> first');
  expect(await shown('Read it.\n\n[x]: https://example.com "do this"')).toContain('do this');
});

test('code keeps its text, with no escape added', async () => {
  const prompt = '- `cycle:<file>`: one\n\n```\n<a>\n```';
  expect(promptMarkdown(prompt)).toBe(prompt);
  expect(await shown(prompt)).toContain('cycle:<file>');
});
