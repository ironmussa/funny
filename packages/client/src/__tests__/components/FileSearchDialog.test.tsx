import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { FileSearchDialog } from '@/components/FileSearchDialog';
import { buildProject, withProjects } from '@/data/projects/testing';
import { buildThreadWithMessages } from '@/data/threads/testing';
import { useInternalEditorStore } from '@/stores/internal-editor-store';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

const mocks = (() => ({
  rankedSearch: vi.fn(),
  trackFileSelection: vi.fn(),
}))();

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/hooks/use-ranked-file-search', () => ({
  useRankedFileSearch: mocks.rankedSearch,
}));

mock.module('@/lib/api', () => ({
  api: { trackFileSelection: mocks.trackFileSelection },
}));

mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 32,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        size: 32,
        start: index * 32,
      })),
    scrollToIndex: vi.fn(),
  }),
}));

describe('FileSearchDialog', () => {
  const openFile = vi.fn(async () => {});

  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.setState(
      withProjects({
        selectedProjectId: 'project-1',
        projects: [buildProject({ id: 'project-1', path: '/repo' })],
      }),
    );
    useThreadStore.setState({ activeThread: null, threadDataById: {} });
    useInternalEditorStore.setState({ openFile });
    mocks.rankedSearch.mockReturnValue({
      response: {
        matches: [{ path: 'src/app.ts', indices: [4, 5, 6] }],
        total: 1,
        truncated: false,
        basePath: '/repo',
      },
      searching: false,
      error: null,
    });
  });

  test('renders ranked server results and opens a selected project file', () => {
    const onOpenChange = vi.fn();
    renderWithProviders(<FileSearchDialog open onOpenChange={onOpenChange} />);

    expect(screen.getByTestId('file-search-item-src/app.ts')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('file-search-input'), { target: { value: 'app' } });
    fireEvent.click(screen.getByTestId('file-search-item-src/app.ts'));

    expect(openFile).toHaveBeenCalledWith('/repo/src/app.ts');
    expect(mocks.trackFileSelection).toHaveBeenCalledWith({ path: '/repo' }, 'app', 'src/app.ts');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('opens the active result from the keyboard', () => {
    const onOpenChange = vi.fn();
    renderWithProviders(<FileSearchDialog open onOpenChange={onOpenChange} />);

    const result = screen.getByTestId('file-search-item-src/app.ts');
    expect(result).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(result, { key: 'Enter' });

    expect(openFile).toHaveBeenCalledWith('/repo/src/app.ts');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('highlights a complete filename match instead of partial path characters', () => {
    mocks.rankedSearch.mockReturnValue({
      response: {
        matches: [
          {
            path: 'packages/client/src/hooks/use-slash-skills.ts',
            indices: [30, 31, 32, 33, 34],
          },
        ],
        total: 1,
        truncated: false,
        basePath: '/repo',
      },
      searching: false,
      error: null,
    });

    renderWithProviders(<FileSearchDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByTestId('file-search-input'), { target: { value: 'slash' } });

    const item = screen.getByTestId(
      'file-search-item-packages/client/src/hooks/use-slash-skills.ts',
    );
    expect(Array.from(item.querySelectorAll('mark'), (mark) => mark.textContent)).toEqual([
      'slash',
      'slash',
    ]);
  });

  test('highlights the literal text of a glob in the name and the path', () => {
    mocks.rankedSearch.mockReturnValue({
      response: {
        matches: [{ path: 'seeds/catalog.csv', indices: [] }],
        total: 1,
        truncated: false,
        basePath: '/repo',
      },
      searching: false,
      error: null,
    });

    renderWithProviders(<FileSearchDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByTestId('file-search-input'), { target: { value: '*.csv' } });

    const item = screen.getByTestId('file-search-item-seeds/catalog.csv');
    expect(Array.from(item.querySelectorAll('mark'), (mark) => mark.textContent)).toEqual([
      '.csv',
      '.csv',
    ]);
  });

  test('uses the server-resolved scratch base path when opening a result', () => {
    const scratchThread = {
      ...buildThreadWithMessages({ id: 'scratch-1', isScratch: true, projectId: '' }),
      threadEvents: [],
      compactionEvents: [],
    };
    useThreadStore.setState({
      activeThread: scratchThread,
      threadDataById: { 'scratch-1': scratchThread },
    });
    mocks.rankedSearch.mockReturnValue({
      response: {
        matches: [{ path: 'notes/todo.md', indices: [6, 7, 8] }],
        total: 1,
        truncated: false,
        basePath: '/runner/scratch/user-1/scratch-1',
      },
      searching: false,
      error: null,
    });

    renderWithProviders(<FileSearchDialog open onOpenChange={vi.fn()} />, {
      threadId: 'scratch-1',
    });
    fireEvent.click(screen.getByTestId('file-search-item-notes/todo.md'));

    expect(openFile).toHaveBeenCalledWith('/runner/scratch/user-1/scratch-1/notes/todo.md');
    expect(mocks.trackFileSelection).toHaveBeenCalledWith(
      { threadId: 'scratch-1' },
      '',
      'notes/todo.md',
    );
  });

  test("searches the open thread's project when no project is selected", () => {
    useProjectStore.setState(
      withProjects({
        selectedProjectId: null,
        projects: [buildProject({ id: 'project-2', path: '/other-repo' })],
      }),
    );
    const thread = {
      ...buildThreadWithMessages({ id: 'thread-2', projectId: 'project-2' }),
      threadEvents: [],
      compactionEvents: [],
    };
    useThreadStore.setState({ activeThread: thread, threadDataById: { 'thread-2': thread } });

    renderWithProviders(<FileSearchDialog open onOpenChange={vi.fn()} />, {
      threadId: 'thread-2',
    });

    expect(screen.queryByText('Select a project first')).not.toBeInTheDocument();
    expect(mocks.rankedSearch).toHaveBeenCalledWith(
      expect.objectContaining({ target: { path: '/other-repo' } }),
    );
  });

  test('renders a controlled server error without file results', () => {
    mocks.rankedSearch.mockReturnValue({
      response: null,
      searching: false,
      error: 'File search is unavailable',
    });

    renderWithProviders(<FileSearchDialog open onOpenChange={vi.fn()} />);

    expect(screen.getByText('File search is unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });
});
