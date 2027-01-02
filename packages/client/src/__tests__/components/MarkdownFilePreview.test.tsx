import { afterEach, describe, expect, test, vi, mock } from 'bun:test';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { MonacoEditorDialog } from '@/components/MonacoEditorDialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import * as editorUtils from '@/lib/editor-utils';

const openFilePreview = vi.fn();

mock.module('@/lib/editor-utils', () => ({ ...editorUtils, openFilePreview }));
mock.module('@/lib/api', () => ({
  api: {
    getFileBlame: vi.fn(async () => ({ isOk: () => false, error: { message: 'untracked' } })),
    getFileHistory: vi.fn(async () => ({ isOk: () => true, value: [] })),
  },
}));

afterEach(() => {
  cleanup();
  openFilePreview.mockClear();
});

function renderReadme(content: string) {
  render(
    <TooltipProvider>
      <MonacoEditorDialog
        open
        onOpenChange={() => {}}
        filePath="/home/u/project/README.md"
        initialContent={content}
      />
    </TooltipProvider>,
  );
}

function rawPath(url: string | null): string | null {
  const parsed = new URL(url ?? '', window.location.origin);
  expect(parsed.pathname).toBe('/api/files/raw');
  return parsed.searchParams.get('path');
}

describe('Markdown file preview', () => {
  test('a relative link opens the file beside the document', () => {
    renderReadme('[`BENCHMARKS.md`](BENCHMARKS.md) has all commands');
    const link = screen.getByRole('link', { name: 'BENCHMARKS.md' });
    expect(rawPath(link.getAttribute('href'))).toBe('/home/u/project/BENCHMARKS.md');
    expect(fireEvent.click(link)).toBe(false);
    expect(openFilePreview).toHaveBeenCalledWith('/home/u/project/BENCHMARKS.md');
  });

  test('a web link keeps its address and opens in a new tab', () => {
    renderReadme('[site](https://example.com/a.md)');
    const link = screen.getByRole('link', { name: 'site' });
    expect(link).toHaveAttribute('href', 'https://example.com/a.md');
    expect(link).toHaveAttribute('target', '_blank');
  });

  test('a relative image loads from the runner', () => {
    renderReadme('![shot](docs/shot.png)');
    expect(rawPath(screen.getByRole('img', { name: 'shot' }).getAttribute('src'))).toBe(
      '/home/u/project/docs/shot.png',
    );
  });
});
