import { describe, expect, spyOn, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import {
  WRITE_FILE_PREVIEW_LINES,
  WriteFileCard,
  writeFilePreview,
} from '@/components/tool-cards/WriteFileCard';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const fileOf = (lines: number) =>
  Array.from({ length: lines }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');

describe('writeFilePreview', () => {
  test('keeps a short file whole', () => {
    expect(writeFilePreview('a\nb', 3)).toEqual({ text: 'a\nb', hiddenLines: 0 });
  });

  test('cuts a long file to its first lines and counts the rest', () => {
    expect(writeFilePreview('a\nb\nc\nd', 2)).toEqual({ text: 'a\nb', hiddenLines: 2 });
  });
});

describe('WriteFileCard', () => {
  test('renders only the first lines of a long file until "show all"', async () => {
    const total = WRITE_FILE_PREVIEW_LINES + 120;
    const { container } = renderWithProviders(
      <WriteFileCard parsed={{ file_path: 'src/big.ts', content: fileOf(total) }} />,
    );
    await flushAsyncUpdates();

    const code = () => container.querySelector('pre')!.textContent ?? '';
    expect(code()).toContain(`line${WRITE_FILE_PREVIEW_LINES} `);
    expect(code()).not.toContain(`line${WRITE_FILE_PREVIEW_LINES + 1} `);

    const showAll = screen.getByTestId('write-file-show-all');
    expect(showAll).toHaveTextContent('120');
    fireEvent.click(showAll);
    await flushAsyncUpdates();

    expect(code()).toContain(`line${total} `);
    expect(screen.queryByTestId('write-file-show-all')).not.toBeInTheDocument();
  });

  test('shows a short file whole, with no "show all"', async () => {
    const { container } = renderWithProviders(
      <WriteFileCard parsed={{ file_path: 'src/small.ts', content: fileOf(5) }} />,
    );
    await flushAsyncUpdates();

    expect(container.querySelector('pre')!.textContent).toContain('line5 ');
    expect(screen.queryByTestId('write-file-show-all')).not.toBeInTheDocument();
  });

  test('draws the code at the size of the other tool cards, not of the message text', async () => {
    const { container } = renderWithProviders(
      <WriteFileCard parsed={{ file_path: 'src/small.ts', content: fileOf(5) }} />,
    );
    // Before and after the highlighter is ready.
    expect(container.querySelector('pre')).toHaveClass('font-mono', 'text-xs');
    await flushAsyncUpdates();
    expect(container.querySelector('pre')).toHaveClass('font-mono', 'text-xs');
  });

  test('downloads the whole file under its own name, also while the card shows part of it', async () => {
    const content = fileOf(WRITE_FILE_PREVIEW_LINES + 10);
    renderWithProviders(<WriteFileCard parsed={{ file_path: '/docs/report.ts', content }} />);
    await flushAsyncUpdates();

    let saved: Blob | undefined;
    let name = '';
    const createUrl = spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      if (blob instanceof Blob) saved = blob;
      return 'blob:file';
    });
    const revokeUrl = spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      name = this.download;
    });
    try {
      fireEvent.click(screen.getByTestId('write-file-download'));
      expect(name).toBe('report.ts');
      expect(await saved?.text()).toBe(content);
    } finally {
      createUrl.mockRestore();
      revokeUrl.mockRestore();
      click.mockRestore();
    }
  });
});
