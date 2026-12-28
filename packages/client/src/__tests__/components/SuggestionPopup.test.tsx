import { afterEach, expect, test } from 'bun:test';

import { cleanup, render, screen } from '@testing-library/react';

import { SuggestionPopup } from '@/components/prompt-editor/SuggestionPopup';
import type { SuggestionItem } from '@/components/prompt-editor/types';
import { FileExtensionIcon } from '@/lib/file-icons';

afterEach(cleanup);

/** The shapes an icon draws. */
const drawing = (root: Element) => root.querySelector('svg')?.innerHTML;

test('a file in the @ picker has the icon of its type, like Ctrl+P', () => {
  const items: SuggestionItem[] = ['src/a.ts', 'README.md'].map((path) => ({
    id: path,
    label: path,
    path,
    type: 'file',
    fileType: 'file',
  }));
  render(
    <SuggestionPopup
      items={items}
      selectedIndex={0}
      onSelect={() => {}}
      onHover={() => {}}
      rect={null}
      type="file"
    />,
  );
  const rows = screen.getAllByRole('button', { hidden: true });
  const { container } = render(<FileExtensionIcon filePath="src/a.ts" />);

  expect(drawing(rows[0])).toBeTruthy();
  expect(drawing(rows[0])).toBe(drawing(container));
  expect(drawing(rows[1])).not.toBe(drawing(rows[0]));
});

test('a glob in the @ picker highlights its literal text', () => {
  render(
    <SuggestionPopup
      items={[{ id: 'a/b.csv', label: 'a/b.csv', path: 'a/b.csv', type: 'file', fileType: 'file' }]}
      selectedIndex={0}
      onSelect={() => {}}
      onHover={() => {}}
      rect={null}
      type="file"
      query="*.csv"
    />,
  );
  const [row] = screen.getAllByRole('button', { hidden: true });
  expect(Array.from(row.querySelectorAll('mark'), (mark) => mark.textContent)).toEqual(['.csv']);
});
