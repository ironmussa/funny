import { afterEach, describe, expect, test, vi, mock } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { FileCode } from 'lucide-react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// Stub the heavy diff renderer (Monaco/VirtualDiff). We only assert the mobile
// chrome + navigation + that read-only/unified props are threaded through.
mock.module('@/components/tool-cards/ExpandedDiffDialog', () => ({
  ExpandedDiffView: (props: {
    filePath: string;
    initialViewMode?: string;
    selectable?: boolean;
    onStagePatch?: unknown;
    onClose?: unknown;
  }) => (
    <div
      data-testid="stub-expanded-diff"
      data-file={props.filePath}
      data-initial-view-mode={props.initialViewMode ?? ''}
      data-selectable={String(!!props.selectable)}
      data-has-onstagepatch={String(!!props.onStagePatch)}
      data-has-onclose={String(!!props.onClose)}
    />
  ),
}));

// Controllable viewport switch for the presenter test.
let mockIsMobile = true;
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => mockIsMobile }));

// Desktop modal stub so the presenter test doesn't pull in Radix Dialog + FileTree.
mock.module('@/components/review-pane/DiffViewerModal', () => ({
  DiffViewerModal: (p: { expandedFile: string | null }) =>
    p.expandedFile ? <div data-testid="expanded-diff-overlay" /> : null,
}));

import { ExpandedDiffPresenter } from '@/components/review-pane/ExpandedDiffPresenter';
import { MobileDiffView } from '@/components/review-pane/MobileDiffView';

function file(path: string): FileDiffSummary {
  return { path, status: 'modified', staged: false };
}

const FILES = [file('a.ts'), file('b.ts'), file('c.ts')];

function mobileProps(
  overrides: Partial<Parameters<typeof MobileDiffView>[0]> = {},
): Parameters<typeof MobileDiffView>[0] {
  const expandedFile = overrides.expandedFile ?? 'a.ts';
  return {
    expandedFile,
    expandedSummary: FILES.find((f) => f.path === expandedFile),
    expandedDiffContent: 'diff body',
    ExpandedIcon: FileCode,
    onClose: vi.fn(),
    onFileSelect: vi.fn(),
    filteredDiffs: FILES,
    summaries: FILES,
    loadingDiff: null,
    diffCache: new Map<string, string>(),
    prThreads: undefined,
    requestFullDiff: vi.fn(),
    handleResolveConflict: vi.fn(),
    ...overrides,
  };
}

/** The view has a history entry of its own, so it needs a router. */
const renderView = (view: ReactElement) => render(view, { wrapper: MemoryRouter });

afterEach(() => {
  mockIsMobile = true;
});

describe('MobileDiffView — full-screen read-only diff', () => {
  test('renders the full-screen overlay (not the desktop dialog) for the open file', () => {
    renderView(<MobileDiffView {...mobileProps()} />);
    expect(screen.getByTestId('mobile-diff-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('expanded-diff-overlay')).not.toBeInTheDocument();
  });

  test('renders nothing when no file is open', () => {
    const { container } = renderView(<MobileDiffView {...mobileProps({ expandedFile: null })} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('is read-only and forces unified view', () => {
    renderView(<MobileDiffView {...mobileProps()} />);
    const stub = screen.getByTestId('stub-expanded-diff');
    expect(stub).toHaveAttribute('data-selectable', 'false');
    expect(stub).toHaveAttribute('data-has-onstagepatch', 'false');
    // The nav-bar back button is the single close affordance — ExpandedDiffView
    // does not get its own onClose (so no duplicate X).
    expect(stub).toHaveAttribute('data-has-onclose', 'false');
    expect(stub).toHaveAttribute('data-initial-view-mode', 'unified');
  });

  test('back button invokes onClose', () => {
    const onClose = vi.fn();
    renderView(<MobileDiffView {...mobileProps({ onClose })} />);
    fireEvent.click(screen.getByTestId('mobile-diff-back'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('MobileDiffView — prev/next navigation', () => {
  test('prev disabled on the first file, next enabled, position 1/3', () => {
    renderView(<MobileDiffView {...mobileProps({ expandedFile: 'a.ts' })} />);
    expect(screen.getByTestId('mobile-diff-position')).toHaveTextContent('1/3');
    expect(screen.getByTestId('mobile-diff-prev')).toBeDisabled();
    expect(screen.getByTestId('mobile-diff-next')).not.toBeDisabled();
  });

  test('next disabled on the last file, prev enabled, position 3/3', () => {
    renderView(<MobileDiffView {...mobileProps({ expandedFile: 'c.ts' })} />);
    expect(screen.getByTestId('mobile-diff-position')).toHaveTextContent('3/3');
    expect(screen.getByTestId('mobile-diff-next')).toBeDisabled();
    expect(screen.getByTestId('mobile-diff-prev')).not.toBeDisabled();
  });

  test('tapping next selects the following file', () => {
    const onFileSelect = vi.fn();
    renderView(<MobileDiffView {...mobileProps({ expandedFile: 'b.ts', onFileSelect })} />);
    fireEvent.click(screen.getByTestId('mobile-diff-next'));
    expect(onFileSelect).toHaveBeenCalledWith('c.ts');
  });

  test('tapping prev selects the preceding file', () => {
    const onFileSelect = vi.fn();
    renderView(<MobileDiffView {...mobileProps({ expandedFile: 'b.ts', onFileSelect })} />);
    fireEvent.click(screen.getByTestId('mobile-diff-prev'));
    expect(onFileSelect).toHaveBeenCalledWith('a.ts');
  });

  test('single file disables both arrows', () => {
    renderView(
      <MobileDiffView
        {...mobileProps({
          expandedFile: 'only.ts',
          filteredDiffs: [file('only.ts')],
          summaries: [file('only.ts')],
        })}
      />,
    );
    expect(screen.getByTestId('mobile-diff-prev')).toBeDisabled();
    expect(screen.getByTestId('mobile-diff-next')).toBeDisabled();
  });

  test('open file excluded by a filter hides the position and disables both arrows', () => {
    renderView(<MobileDiffView {...mobileProps({ expandedFile: 'z.ts' })} />);
    expect(screen.queryByTestId('mobile-diff-position')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-diff-prev')).toBeDisabled();
    expect(screen.getByTestId('mobile-diff-next')).toBeDisabled();
  });
});

describe('ExpandedDiffPresenter — viewport switch', () => {
  // SAFETY: the presenter forwards a superset of props, and these tests only
  // render its mobile/desktop switch, which reads the MobileDiffView subset.
  const presenterProps = () => mobileProps() as Parameters<typeof ExpandedDiffPresenter>[0];

  test('mobile viewport renders the full-screen overlay, not the desktop dialog', () => {
    mockIsMobile = true;
    renderView(<ExpandedDiffPresenter {...presenterProps()} />);
    expect(screen.getByTestId('mobile-diff-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('expanded-diff-overlay')).not.toBeInTheDocument();
  });

  test('desktop viewport renders the centered dialog, not the mobile overlay', () => {
    mockIsMobile = false;
    renderView(<ExpandedDiffPresenter {...presenterProps()} />);
    expect(screen.getByTestId('expanded-diff-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-diff-overlay')).not.toBeInTheDocument();
  });
});
