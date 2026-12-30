import {
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type Mock,
  mock,
  setDefaultTimeout,
} from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { EditFileCard } from '@/components/tool-cards/EditFileCard';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useMediaPreviewStore } from '@/stores/media-preview-store';

import {
  buildIntersectionEntry,
  buildIntersectionObserver,
  expectInstance,
} from '../helpers/builders-components';
import { installTestDataLayer } from '../helpers/data-layer-harness';
import { unmockedExport } from '../helpers/unmocked-export';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

interface IntersectionObserverState {
  callback: IntersectionObserverCallback | null;
  observe: Mock<(...args: any[]) => any>;
  disconnect: Mock<(...args: any[]) => any>;
}

const intersectionObserverState = ((): IntersectionObserverState => ({
  callback: null,
  observe: vi.fn(),
  disconnect: vi.fn(),
}))();

const apiMocks = (() => ({
  getFileDiff: vi.fn(),
  readFile: vi.fn(() => Promise.resolve({ isErr: () => true })),
}))();

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/VirtualDiff', () => ({
  VirtualDiff: ({
    'data-testid': testId,
    unifiedDiff,
  }: {
    'data-testid'?: string;
    unifiedDiff?: string;
  }) => <div data-testid={testId ?? 'virtual-diff'} data-unified-diff={unifiedDiff ?? ''} />,
}));

mock.module('@/lib/api', () => ({
  api: {
    readFile: apiMocks.readFile,
  },
}));

mock.module('@/lib/api/git', () => ({ gitApi: { getFileDiff: apiMocks.getFileDiff } }));

mock.module('@/stores/thread-context', () => ({
  useThreadId: () => 'thread-1',
  useThreadProjectId: () => undefined,
  useThreadWorktreePath: () => undefined,
  useThreadWorkspacePath: () => undefined,
  useThreadSelector: () => undefined,
  ThreadProvider: unmockedExport,
  useOptionalThreadId: unmockedExport,
  useThreadStatus: unmockedExport,
  useOptionalThreadProjectId: unmockedExport,
  useThreadBranch: unmockedExport,
  useThreadMessages: unmockedExport,
  useThreadEvents: unmockedExport,
  useCompactionEvents: unmockedExport,
  useThreadCore: unmockedExport,
  useActiveThreadView: unmockedExport,
  useThreadViewById: unmockedExport,
  useThreadViewSelect: unmockedExport,
  getThreadById: unmockedExport,
}));

mock.module('@/stores/project-store', () => ({
  useProjectStore: Object.assign(
    (selector: (state: { projects: never[] }) => unknown) => selector({ projects: [] }),
    {
      getState: () => ({ projects: [] }),
      subscribe: () => () => {},
    },
  ),
}));

mock.module('@/stores/settings-store', () => ({
  DIFF_ROW_HEIGHT_PX: { small: 15, default: 17, large: 18 },
  editorLabels: { cursor: 'Cursor' },
  useSettingsStore: Object.assign(
    (selector: (state: { defaultEditor: string; fontSize: string }) => unknown) =>
      selector({ defaultEditor: 'cursor', fontSize: 'default' }),
    { getState: () => ({ defaultEditor: 'cursor', useInternalEditor: false }) },
  ),
}));

describe('EditFileCard', () => {
  beforeEach(() => {
    intersectionObserverState.callback = null;
    intersectionObserverState.observe.mockClear();
    intersectionObserverState.disconnect.mockClear();
    installTestDataLayer();
    apiMocks.getFileDiff.mockReset();

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly scrollMargin = '';
      readonly thresholds = [];

      constructor(callback: IntersectionObserverCallback) {
        intersectionObserverState.callback = callback;
      }

      observe = intersectionObserverState.observe;
      unobserve = vi.fn();
      disconnect = intersectionObserverState.disconnect;
      takeRecords = () => [];
    }

    stubGlobal('IntersectionObserver', MockIntersectionObserver);
  });

  test('keeps the inline diff slot height stable while lazy-mounting the diff', async () => {
    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            file_path: '/repo/src/app.ts',
            old_string: 'const value = 1;\nconsole.log(value);',
            new_string: 'const value = 2;\nconsole.log(value);',
          }}
        />
      </TooltipProvider>,
    );

    const placeholder = screen.getByTestId('edit-file-inline-diff-placeholder');
    const slot = expectInstance(placeholder.parentElement, HTMLElement);
    const reservedHeight = slot.style.getPropertyValue('--edit-file-diff-slot-height');

    expect(reservedHeight).toMatch(/^\d+px$/);
    expect(slot).toHaveClass('h-[var(--edit-file-diff-slot-height)]');
    // The border is not part of the rows' height: inside it, every diff overflowed by 1px.
    expect(slot).toHaveClass('box-content');

    await act(async () => {
      intersectionObserverState.callback?.(
        [buildIntersectionEntry({ isIntersecting: true })],
        buildIntersectionObserver(),
      );
    });

    const diff = await screen.findByTestId('edit-file-inline-diff');
    expect(diff.parentElement).toBe(slot);
    expect(slot.style.getPropertyValue('--edit-file-diff-slot-height')).toBe(reservedHeight);
    expect(screen.queryByTestId('edit-file-inline-diff-placeholder')).not.toBeInTheDocument();
  });

  test('the placeholder of a diff far from the viewport runs no animation', () => {
    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            file_path: '/repo/src/app.ts',
            old_string: 'const a = 1;',
            new_string: 'const a = 2;',
          }}
        />
      </TooltipProvider>,
    );

    // The grid lays out every row, so an endless animation in an off-screen
    // placeholder repainted the whole page on every frame.
    const placeholder = screen.getByTestId('edit-file-inline-diff-placeholder');
    expect(placeholder.querySelector('[class*="animate-"]')).toBeNull();
  });

  test('sizes the inline diff from visible folded rows instead of raw patch lines', () => {
    const contextBefore = Array.from({ length: 30 }, (_, index) => ` before ${index}`);
    const contextAfter = Array.from({ length: 30 }, (_, index) => ` after ${index}`);
    const rawDiff = [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,61 +1,60 @@',
      ...contextBefore,
      '-const removed = true;',
      ...contextAfter,
    ].join('\n');

    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            changes: {
              '/repo/src/app.ts': {
                type: 'update',
                unified_diff: rawDiff,
              },
            },
          }}
        />
      </TooltipProvider>,
    );

    const slot = expectInstance(
      screen.getByTestId('edit-file-inline-diff-placeholder').parentElement,
      HTMLElement,
    );

    // 1 hunk + (3 context + 1 fold + 3 context) on each side + 1 changed row = 16 rows × 17px.
    expect(slot.style.getPropertyValue('--edit-file-diff-slot-height')).toBe('272px');
  });

  test('mounts a visible diff when IntersectionObserver does not notify', async () => {
    stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    stubGlobal('cancelAnimationFrame', vi.fn());
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 24,
      width: 480,
      height: 64,
      top: 24,
      right: 480,
      bottom: 88,
      left: 0,
      toJSON: () => ({}),
    });

    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            file_path: '/repo/src/app.ts',
            old_string: 'const value = 1;',
            new_string: 'const value = 2;',
          }}
        />
      </TooltipProvider>,
    );

    expect(await screen.findByTestId('edit-file-inline-diff')).toBeInTheDocument();
    unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('renders Codex changes-map edit calls as diffs', async () => {
    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            file_path: '/repo/src/app.ts',
            new_string: 'export const value = 1;\n',
            changes: {
              '/repo/src/app.ts': {
                type: 'add',
                content: 'export const value = 1;\n',
              },
              '/repo/src/config.ts': {
                type: 'update',
                unified_diff:
                  '@@ -1,1 +1,1 @@\n-export const port = 3000;\n+export const port = 5173;',
              },
            },
          }}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText('/repo/src/app.ts +1')).toBeInTheDocument();
    const placeholder = screen.getByTestId('edit-file-inline-diff-placeholder');
    const slot = placeholder.parentElement;

    await act(async () => {
      intersectionObserverState.callback?.(
        [buildIntersectionEntry({ isIntersecting: true })],
        buildIntersectionObserver(),
      );
    });

    const diff = await screen.findByTestId('edit-file-inline-diff');
    expect(diff.parentElement).toBe(slot);
    expect(diff.getAttribute('data-unified-diff')).toContain('+export const value = 1;');
  });

  test('renders combined merge diffs from Codex changes maps', async () => {
    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            changes: {
              '/repo/src/AssemblyManager.tsx': {
                type: 'update',
                unified_diff: [
                  'diff --cc src/AssemblyManager.tsx',
                  '@@@ -10,1 -10,1 +10,1 @@@',
                  ' -const before = true;',
                  ' +const after = true;',
                ].join('\n'),
              },
            },
          }}
        />
      </TooltipProvider>,
    );

    await act(async () => {
      intersectionObserverState.callback?.(
        [buildIntersectionEntry({ isIntersecting: true })],
        buildIntersectionObserver(),
      );
    });

    const diff = await screen.findByTestId('edit-file-inline-diff');
    expect(diff.getAttribute('data-unified-diff')).toContain('@@@ -10,1 -10,1 +10,1 @@@');
  });

  test('loads the diff for the SDK path-and-kind change format', async () => {
    apiMocks.getFileDiff.mockResolvedValue({
      isErr: () => false,
      isOk: () => true,
      value: {
        diff: '@@ -1,1 +1,1 @@\n-export const port = 3000;\n+export const port = 5173;',
      },
    });

    render(
      <TooltipProvider>
        <EditFileCard
          hideLabel
          parsed={{
            changes: [{ path: '/repo/src/config.ts', kind: 'update' }],
          }}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText('/repo/src/config.ts')).toBeInTheDocument();
    expect(apiMocks.getFileDiff).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByTestId('edit-file-inline-diff-loading')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.getFileDiff).toHaveBeenCalledWith(
        'thread-1',
        '/repo/src/config.ts',
        false,
        expect.any(AbortSignal),
        'full',
      ),
    );

    await act(async () => {
      intersectionObserverState.callback?.(
        [buildIntersectionEntry({ isIntersecting: true })],
        buildIntersectionObserver(),
      );
    });

    const diff = await screen.findByTestId('edit-file-inline-diff');
    expect(diff.getAttribute('data-unified-diff')).toContain('+export const port = 5173;');
  });

  test('explains when a historical SDK change no longer has a Git diff', async () => {
    apiMocks.getFileDiff.mockResolvedValue({
      isErr: () => false,
      isOk: () => true,
      value: { diff: '' },
    });

    render(
      <TooltipProvider>
        <EditFileCard parsed={{ changes: [{ path: '/repo/src/config.ts', kind: 'update' }] }} />
      </TooltipProvider>,
    );

    const unavailable = await screen.findByTestId('edit-file-inline-diff-unavailable');
    expect(unavailable).toHaveTextContent('tools.diffUnavailableNoTracking');
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    await waitFor(() => expect(apiMocks.getFileDiff).toHaveBeenCalledTimes(2));
  });

  test('does not leave a blank panel when a captured change has no diff hunk', async () => {
    apiMocks.getFileDiff.mockResolvedValue({
      isErr: () => false,
      isOk: () => true,
      value: { diff: 'diff --git a/src/config.ts b/src/config.ts\nBinary files differ' },
    });

    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            changes: {
              '/repo/src/config.ts': {
                type: 'update',
                unified_diff: 'diff --git a/src/config.ts b/src/config.ts\nBinary files differ',
              },
            },
          }}
        />
      </TooltipProvider>,
    );

    expect(await screen.findByTestId('edit-file-inline-diff-unavailable')).toBeInTheDocument();
    expect(apiMocks.getFileDiff).toHaveBeenCalledTimes(1);
  });

  test('treats hideLabel as the initial uncontrolled expansion default', () => {
    const parsed = {
      file_path: '/repo/src/app.ts',
      old_string: 'const value = 1;',
      new_string: 'const value = 2;',
    };
    const { rerender } = render(
      <TooltipProvider>
        <EditFileCard parsed={parsed} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'tools.editFile' }));
    expect(screen.queryByTestId('edit-file-inline-diff-placeholder')).not.toBeInTheDocument();

    rerender(
      <TooltipProvider>
        <EditFileCard parsed={parsed} hideLabel />
      </TooltipProvider>,
    );

    expect(screen.queryByTestId('edit-file-inline-diff-placeholder')).not.toBeInTheDocument();
  });

  test('renders file path and inline diff for Antigravity PascalCase Target/Replacement input', async () => {
    render(
      <TooltipProvider>
        <EditFileCard
          hideLabel
          parsed={{
            file_path: '/repo/src/antigravity.ts',
            Path: '/repo/src/antigravity.ts',
            Target: 'const a = 1;',
            Replacement: 'const a = 2;',
          }}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText('/repo/src/antigravity.ts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'tools.editFile' }));
    await act(async () => {
      intersectionObserverState.callback?.(
        [buildIntersectionEntry({ isIntersecting: true })],
        buildIntersectionObserver(),
      );
    });

    const diff = await screen.findByTestId('edit-file-inline-diff');
    expect(diff.getAttribute('data-unified-diff')).toContain('-const a = 1;');
    expect(diff.getAttribute('data-unified-diff')).toContain('+const a = 2;');
  });

  test('keeps the file path visible and loads live diff for path-only Edit calls', async () => {
    apiMocks.getFileDiff.mockResolvedValue({
      isErr: () => false,
      isOk: () => true,
      value: {
        diff: '@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;',
      },
    });

    render(
      <TooltipProvider>
        <EditFileCard hideLabel parsed={{ file_path: '/repo/src/path-only.ts' }} />
      </TooltipProvider>,
    );

    expect(screen.getByText('/repo/src/path-only.ts')).toBeInTheDocument();
    expect(apiMocks.getFileDiff).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'tools.editFile' }));
    await waitFor(() =>
      expect(apiMocks.getFileDiff).toHaveBeenCalledWith(
        'thread-1',
        '/repo/src/path-only.ts',
        false,
        expect.any(AbortSignal),
        'full',
      ),
    );
  });

  test('keeps the file path visible when old_string equals new_string without fetching a live diff', () => {
    render(
      <TooltipProvider>
        <EditFileCard
          parsed={{
            file_path: '/repo/src/same.ts',
            old_string: 'const x = 1;',
            new_string: 'const x = 1;',
          }}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText('/repo/src/same.ts')).toBeInTheDocument();
    expect(apiMocks.getFileDiff).not.toHaveBeenCalled();
  });

  test('opens a written PDF in the media preview instead of the editor', () => {
    useMediaPreviewStore.getState().close();
    render(
      <TooltipProvider>
        <EditFileCard parsed={{ file_path: '/repo/docs/report.pdf', content: '%PDF-1.7' }} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByTestId('edit-file-preview-media'));

    expect(useMediaPreviewStore.getState()).toMatchObject({
      isOpen: true,
      filePath: '/repo/docs/report.pdf',
    });
  });

  test('falls back to description when an Edit call has no file path', () => {
    render(
      <TooltipProvider>
        <EditFileCard hideLabel parsed={{ description: 'File a.txt' }} />
      </TooltipProvider>,
    );

    expect(screen.getByText('File a.txt')).toBeInTheDocument();
  });
});
