import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ResultAsync, okAsync } from 'neverthrow';

import { mockT } from '../helpers/mock-i18n';

const mockBrowseFiles = (() => vi.fn())();

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/lib/api', () => ({
  api: { browseFiles: mockBrowseFiles },
}));

// Show the collapsed folders the pane hands the tree, sorted, so a test can read them.
mock.module('@/components/FileTree', () => ({
  FileTree: ({
    collapsedFolders,
    onCollapsedFoldersChange,
  }: {
    collapsedFolders?: Set<string>;
    onCollapsedFoldersChange?: (next: Set<string>) => void;
  }) => (
    <button
      data-testid="project-files-tree"
      onClick={() => onCollapsedFoldersChange?.(new Set(['docs']))}
    >
      {[...(collapsedFolders ?? [])].sort().join(',')}
    </button>
  ),
}));

const { ProjectFilesPane } = await import('@/components/ProjectFilesPane');
const { seedProjects } = await import('@/data/projects/testing');
const { useProjectStore } = await import('@/stores/project-store');

import { renderWithProviders } from '../helpers/render';

const STORAGE_PREFIX = 'project-files-collapsed:';

function seed() {
  // SAFETY: the pane reads only `id` and `path` from a project row.
  seedProjects([{ id: 'p1', path: '/repo-a' } as never, { id: 'p2', path: '/repo-b' } as never]);
}

describe('ProjectFilesPane collapsed folders', () => {
  beforeEach(() => {
    localStorage.clear();
    mockBrowseFiles.mockReset();
    mockBrowseFiles.mockImplementation((path: string) =>
      okAsync({
        files: path === '/repo-a' ? ['src/a.ts', 'docs/readme.md'] : ['lib/b.ts'],
        truncated: false,
      }),
    );
    seed();
    useProjectStore.setState({ selectedProjectId: 'p1' });
  });

  test('collapses every folder after the first load and saves it', async () => {
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    await waitFor(() =>
      expect(screen.getByTestId('project-files-tree')).toHaveTextContent('docs,src'),
    );
    expect(JSON.parse(localStorage.getItem(`${STORAGE_PREFIX}/repo-a`) ?? '[]').sort()).toEqual([
      'docs',
      'src',
    ]);
  });

  test('restores the saved folders of the project it switches to', async () => {
    localStorage.setItem(`${STORAGE_PREFIX}/repo-a`, JSON.stringify(['src']));
    localStorage.setItem(`${STORAGE_PREFIX}/repo-b`, JSON.stringify([]));
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    await waitFor(() => expect(screen.getByTestId('project-files-tree')).toHaveTextContent('src'));

    act(() => useProjectStore.setState({ selectedProjectId: 'p2' }));
    await waitFor(() =>
      expect(mockBrowseFiles).toHaveBeenCalledWith('/repo-b', undefined, 10000, undefined),
    );
    await waitFor(() => expect(screen.getByTestId('project-files-tree')).toHaveTextContent(/^$/));
    expect(localStorage.getItem(`${STORAGE_PREFIX}/repo-b`)).toBe('[]');
  });

  test('collapses a new project without saved folders once its own files load', async () => {
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    await waitFor(() =>
      expect(screen.getByTestId('project-files-tree')).toHaveTextContent('docs,src'),
    );

    act(() => useProjectStore.setState({ selectedProjectId: 'p2' }));
    await waitFor(() => expect(screen.getByTestId('project-files-tree')).toHaveTextContent('lib'));
    expect(localStorage.getItem(`${STORAGE_PREFIX}/repo-b`)).toBe('["lib"]');
  });
});

describe('ProjectFilesPane folders while filtering', () => {
  test('regression: a filter opens the folders of its matches, and clearing it restores them', async () => {
    localStorage.clear();
    mockBrowseFiles.mockReset();
    mockBrowseFiles.mockImplementation(() =>
      okAsync({ files: ['src/report.ts', 'docs/report.md'], truncated: false }),
    );
    seed();
    useProjectStore.setState({ selectedProjectId: 'p1' });
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    const tree = () => screen.getByTestId('project-files-tree');
    const type = (value: string) =>
      fireEvent.change(screen.getByTestId('project-files-filter-input'), { target: { value } });
    await waitFor(() => expect(tree()).toHaveTextContent('docs,src'));
    const saved = localStorage.getItem(`${STORAGE_PREFIX}/repo-a`);

    type('repo');
    expect(tree()).toHaveTextContent(/^$/);
    // A folder closed by hand stays closed, until the query changes.
    fireEvent.click(tree());
    expect(tree()).toHaveTextContent(/^docs$/);
    type('report');
    expect(tree()).toHaveTextContent(/^$/);

    type('');
    expect(tree()).toHaveTextContent('docs,src');
    expect(localStorage.getItem(`${STORAGE_PREFIX}/repo-a`)).toBe(saved);
  });
});

describe('ProjectFilesPane filter', () => {
  beforeEach(() => {
    localStorage.clear();
    mockBrowseFiles.mockReset();
    mockBrowseFiles.mockImplementation(() => okAsync({ files: ['src/a.ts'], truncated: true }));
    seed();
    useProjectStore.setState({ selectedProjectId: 'p1' });
  });

  test('asks the runner to filter the whole listing, not only the first page', async () => {
    // Regression: the filter ran only over the first 10 000 files the pane had
    // received, so a file past them (behind a big ignored venv) was never found.
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    await waitFor(() => expect(mockBrowseFiles).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByTestId('project-files-filter-input'), {
      target: { value: 'pdf' },
    });

    await waitFor(() =>
      expect(mockBrowseFiles).toHaveBeenLastCalledWith('/repo-a', undefined, 10000, {
        filter: { text: 'pdf', caseSensitive: false },
      }),
    );
  });

  test('the refresh button makes the runner list the directory again', async () => {
    // Opening the pane and typing in the filter are answered from the list the
    // runner keeps; only the button asks for a new one.
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    await waitFor(() =>
      expect(mockBrowseFiles).toHaveBeenLastCalledWith('/repo-a', undefined, 10000, undefined),
    );

    fireEvent.click(screen.getByTestId('project-files-refresh'));
    await waitFor(() =>
      expect(mockBrowseFiles).toHaveBeenLastCalledWith('/repo-a', undefined, 10000, {
        refresh: true,
      }),
    );
  });

  test('says it is searching until the runner answers the filter', async () => {
    // Regression: the filtered answer arrived seconds later with no sign that
    // a search was running, so the first (partial) matches looked final.
    let answer: (value: { files: string[]; truncated: boolean }) => void = () => {};
    renderWithProviders(<ProjectFilesPane />, { threadId: null });
    await waitFor(() => expect(mockBrowseFiles).toHaveBeenCalledTimes(1));

    mockBrowseFiles.mockImplementation(() =>
      ResultAsync.fromSafePromise(new Promise((resolve) => (answer = resolve))),
    );
    fireEvent.change(screen.getByTestId('project-files-filter-input'), {
      target: { value: 'pdf' },
    });
    expect(screen.getByTestId('project-files-filter-count')).toHaveTextContent('Searching');

    await waitFor(() => expect(mockBrowseFiles).toHaveBeenCalledTimes(2));
    act(() => answer({ files: ['docs/a.pdf', 'b/x.pdf'], truncated: false }));
    await waitFor(() =>
      expect(screen.getByTestId('project-files-filter-count')).toHaveTextContent(/^2$/),
    );
  });
});
