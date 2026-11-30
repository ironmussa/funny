import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { render } from '@testing-library/react';
import type { DockviewReadyEvent } from 'dockview-react';

import type { BottomTabSpec } from '@/components/dockview/types';
import { DockviewLayout } from '@/components/DockviewLayout';

interface DockviewMockState {
  api: MockDockviewApi | undefined;
  readyCalled: boolean;
}

const dockviewMock = ((): DockviewMockState => ({
  api: undefined,
  readyCalled: false,
}))();

mock.module('next-themes', () => ({
  useTheme: () => ({ resolvedTheme: 'light' }),
}));

mock.module('dockview-react', () => ({
  DockviewReact: (props: { onReady?: (event: DockviewReadyEvent) => void }) => {
    if (!dockviewMock.readyCalled) {
      dockviewMock.readyCalled = true;
      // SAFETY: DockviewLayout reads only `event.api`, which the mock api covers.
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
      props.onReady?.({ api: dockviewMock.api } as unknown as DockviewReadyEvent);
    }
    return <div data-testid="mock-dockview" />;
  },
}));

type MockDockviewGroup = {
  id: string;
  panels: MockDockviewPanel[];
  width: number;
  height: number;
  header: { hidden: boolean };
  element: HTMLElement;
  isCollapsed: ReturnType<typeof vi.fn>;
  setSize: ReturnType<typeof vi.fn>;
  onDidDimensionsChange: ReturnType<typeof vi.fn>;
  expand: ReturnType<typeof vi.fn>;
  collapse: ReturnType<typeof vi.fn>;
  api: {
    location: { type: 'grid' };
    setConstraints: ReturnType<typeof vi.fn>;
    setSize: (size: { width?: number }) => void;
    /** Whether the group is shown in the grid (a hidden group keeps its place). */
    isVisible: boolean;
    setVisible: (visible: boolean) => void;
  };
};

type MockDockviewPanel = {
  id: string;
  title: string;
  group: MockDockviewGroup;
  api: {
    isActive: boolean;
    close: ReturnType<typeof vi.fn>;
    setSize: ReturnType<typeof vi.fn>;
    setActive: ReturnType<typeof vi.fn>;
  };
};

type MockDockviewApi = {
  panels: MockDockviewPanel[];
  readonly groups: MockDockviewGroup[];
  addPanel: ReturnType<typeof vi.fn>;
  getPanel: ReturnType<typeof vi.fn>;
  addEdgeGroup: ReturnType<typeof vi.fn>;
  getEdgeGroup: ReturnType<typeof vi.fn>;
  onDidActivePanelChange: ReturnType<typeof vi.fn>;
  onDidRemovePanel: ReturnType<typeof vi.fn>;
  onDidLayoutChange: ReturnType<typeof vi.fn>;
  toJSON: ReturnType<typeof vi.fn>;
  fromJSON: ReturnType<typeof vi.fn>;
};

function createGroup(id: string, height = 300): MockDockviewGroup {
  const group: MockDockviewGroup = {
    id,
    panels: [],
    width: 500,
    height,
    header: { hidden: false },
    element: document.createElement('div'),
    isCollapsed: vi.fn(() => false),
    // Dockview resizes the group to what was asked.
    setSize: vi.fn((size: { width?: number }) => {
      if (typeof size.width === 'number') group.width = size.width;
    }),
    onDidDimensionsChange: vi.fn(() => ({ dispose: () => {} })),
    expand: vi.fn(),
    collapse: vi.fn(),
    api: {
      location: { type: 'grid' },
      setConstraints: vi.fn(),
      setSize: (size) => group.setSize(size),
      isVisible: true,
      setVisible: (visible) => {
        group.api.isVisible = visible;
      },
    },
  };
  return group;
}

function createMockDockviewApi(): MockDockviewApi {
  const edgeGroups = new Map<string, MockDockviewGroup>();
  const api = {
    panels: new Array<MockDockviewPanel>(),
    /** The groups that hold a panel, edge groups included, like dockview's. */
    get groups(): MockDockviewGroup[] {
      return [...new Set(api.panels.map((panel) => panel.group))];
    },
    addPanel: vi.fn(
      (options: { id: string; title?: string; position?: any; initialHeight?: number }) => {
        let group: MockDockviewGroup | undefined;
        const referencePanelId = options.position?.referencePanel;
        const referenceGroupId = options.position?.referenceGroup;

        if (options.position?.direction === 'within' && referencePanelId) {
          group = api.panels.find((panel) => panel.id === referencePanelId)?.group;
        } else if (referenceGroupId) {
          group = edgeGroups.get(referenceGroupId);
        }

        group ??= createGroup(`group:${options.id}`, options.initialHeight ?? 300);

        const panel: MockDockviewPanel = {
          id: options.id,
          title: options.title ?? options.id,
          group,
          api: {
            isActive: false,
            close: vi.fn(() => {
              api.panels = api.panels.filter((p) => p !== panel);
              group.panels = group.panels.filter((p) => p !== panel);
            }),
            setSize: vi.fn(({ height }: { height?: number }) => {
              if (typeof height === 'number') group.height = height;
            }),
            setActive: vi.fn(() => {
              panel.api.isActive = true;
            }),
          },
        };
        group.panels.push(panel);
        api.panels.push(panel);
        return panel;
      },
    ),
    getPanel: vi.fn((id: string) => api.panels.find((panel) => panel.id === id)),
    addEdgeGroup: vi.fn((_side: string, options: { id: string; initialSize?: number }) => {
      edgeGroups.set(options.id, createGroup(options.id, options.initialSize ?? 300));
    }),
    getEdgeGroup: vi.fn((side: string) => edgeGroups.get(`${side}-edge`) ?? null),
    onDidActivePanelChange: vi.fn(),
    onDidRemovePanel: vi.fn(),
    onDidLayoutChange: vi.fn(),
    toJSON: vi.fn(() => ({ grid: {}, panels: {} })),
    fromJSON: vi.fn(),
  };
  return api;
}

function terminalTabs(): BottomTabSpec[] {
  return [
    { id: 'one', title: 'One', content: <div>One</div> },
    { id: 'two', title: 'Two', content: <div>Two</div> },
  ];
}

describe('DockviewLayout bottom pane visibility', () => {
  beforeEach(() => {
    localStorage.clear();
    dockviewMock.api = createMockDockviewApi();
    dockviewMock.readyCalled = false;
  });

  test('hides terminal tabs without closing their dockview panels', () => {
    const tabs = terminalTabs();
    const { rerender } = render(
      <DockviewLayout left={<div />} center={<div />} bottomTabs={tabs} bottomPaneOpen />,
    );

    const api = dockviewMock.api!;
    const bottomPanels = api.panels.filter((panel) => panel.id.startsWith('bottom:'));
    expect(bottomPanels).toHaveLength(2);

    rerender(
      <DockviewLayout left={<div />} center={<div />} bottomTabs={tabs} bottomPaneOpen={false} />,
    );

    expect(api.panels.filter((panel) => panel.id.startsWith('bottom:'))).toHaveLength(2);
    expect(bottomPanels[0].api.close).not.toHaveBeenCalled();
    expect(bottomPanels[1].api.close).not.toHaveBeenCalled();
    expect(bottomPanels[0].group.api.isVisible).toBe(false);

    rerender(<DockviewLayout left={<div />} center={<div />} bottomTabs={tabs} bottomPaneOpen />);

    expect(api.panels.filter((panel) => panel.id.startsWith('bottom:'))).toHaveLength(2);
    expect(bottomPanels[0].group.api.isVisible).toBe(true);
  });
});

describe('DockviewLayout keeps dragged sizes across thread switches', () => {
  beforeEach(() => {
    localStorage.clear();
    dockviewMock.api = createMockDockviewApi();
    dockviewMock.readyCalled = false;
  });

  /** Simulates the user dragging a splitter: dockview resizes the group and
   *  fires `onDidLayoutChange`, which DockviewLayout persists. */
  function fireLayoutChange(api: MockDockviewApi) {
    for (const call of api.onDidLayoutChange.mock.calls) (call[0] as () => void)();
  }

  function lastAddOptions(api: MockDockviewApi, id: string) {
    const calls = api.addPanel.mock.calls.filter((c) => (c[0] as { id: string }).id === id);
    return calls[calls.length - 1]?.[0] as { initialWidth?: number; initialHeight?: number };
  }

  test('hides and shows the browser in place, at the width the user dragged it to', () => {
    const props = { left: <div />, center: <div />, browser: <div />, initialBrowserWidth: 480 };
    const { rerender } = render(<DockviewLayout {...props} browserOpen />);
    const api = dockviewMock.api!;
    expect(lastAddOptions(api, 'browser').initialWidth).toBe(480);

    api.getPanel('browser')!.group.width = 900;
    fireLayoutChange(api);

    // Closing hides its group: the panel keeps its place and the width dragged to.
    rerender(<DockviewLayout {...props} browserOpen={false} />);
    expect(api.getPanel('browser')!.group.api.isVisible).toBe(false);
    rerender(<DockviewLayout {...props} browserOpen />);

    expect(api.getPanel('browser')!.group.api.isVisible).toBe(true);
    expect(api.getPanel('browser')!.group.width).toBe(900);
    expect(api.addPanel.mock.calls.filter(([o]) => o.id === 'browser')).toHaveLength(1);
  });

  const desktopDock = (open: boolean, onClose?: () => void) => [
    { id: 'desktop' as const, title: 'Escritorio', content: <div />, open, onClose },
  ];

  test('the Desktop dock is its own panel with a tab, hidden and shown in place', () => {
    const props = { left: <div />, center: <div /> };
    const { rerender } = render(<DockviewLayout {...props} sideDocks={desktopDock(true)} />);
    const api = dockviewMock.api!;
    const added = lastAddOptions(api, 'desktop') as { title?: string; initialWidth?: number };
    expect(added.title).toBe('Escritorio');
    expect(added.initialWidth).toBe(480);

    api.getPanel('desktop')!.group.width = 640;
    fireLayoutChange(api);
    rerender(<DockviewLayout {...props} sideDocks={desktopDock(false)} />);
    expect(api.getPanel('desktop')!.group.api.isVisible).toBe(false);
    rerender(<DockviewLayout {...props} sideDocks={desktopDock(true)} />);
    expect(api.getPanel('desktop')!.group.width).toBe(640);
    expect(api.addPanel.mock.calls.filter(([o]) => o.id === 'desktop')).toHaveLength(1);
  });

  test('closing the Desktop dock from its tab tells the owner; closing it by prop does not', () => {
    const onDesktopClose = vi.fn();
    const props = { left: <div />, center: <div /> };
    const { rerender } = render(
      <DockviewLayout {...props} sideDocks={desktopDock(true, onDesktopClose)} />,
    );
    const api = dockviewMock.api!;
    // The mock's close does not report the removal, as dockview does: report it here.
    const reportRemoved = (panel: { id: string }) => {
      for (const call of api.onDidRemovePanel.mock.calls) {
        (call[0] as (removed: { id: string }) => void)(panel);
      }
    };

    const panel = api.getPanel('desktop')!;
    rerender(<DockviewLayout {...props} sideDocks={desktopDock(false, onDesktopClose)} />);
    expect(panel.api.close).not.toHaveBeenCalled();
    expect(onDesktopClose).not.toHaveBeenCalled();

    rerender(<DockviewLayout {...props} sideDocks={desktopDock(true, onDesktopClose)} />);
    panel.api.close();
    reportRemoved(panel);
    expect(onDesktopClose).toHaveBeenCalledTimes(1);
  });

  test('the Files dock is its own panel beside the Desktop dock, each with its own width', () => {
    const onFilesClose = vi.fn();
    const docks = (files: boolean) => [
      { id: 'desktop' as const, title: 'Desktop', content: <div />, open: true },
      {
        id: 'files' as const,
        title: 'Files',
        content: <div />,
        open: files,
        onClose: onFilesClose,
      },
    ];
    const props = { left: <div />, center: <div />, rightPaneOpen: true };
    const { rerender } = render(<DockviewLayout {...props} sideDocks={docks(true)} />);
    const api = dockviewMock.api!;
    const added = lastAddOptions(api, 'files') as { title?: string; initialWidth?: number };
    expect(added.title).toBe('Files');
    expect(added.initialWidth).toBe(320);

    api.getPanel('files')!.group.width = 360;
    fireLayoutChange(api);
    expect(localStorage.getItem('dockview.files_width')).toBe('360');

    // Hiding the files leaves the Desktop dock shown.
    rerender(<DockviewLayout {...props} sideDocks={docks(false)} />);
    expect(api.getPanel('files')!.group.api.isVisible).toBe(false);
    expect(api.getPanel('desktop')!.group.api.isVisible).toBe(true);
    expect(onFilesClose).not.toHaveBeenCalled();
  });

  test('re-adds the terminal group at the height the user dragged it to', () => {
    const tabs = terminalTabs();
    const props = { left: <div />, center: <div />, bottomPaneOpen: true };
    const { rerender } = render(<DockviewLayout {...props} bottomTabs={tabs} />);
    const api = dockviewMock.api!;

    api.panels.find((p) => p.id.startsWith('bottom:'))!.group.height = 520;
    fireLayoutChange(api);

    // A thread in a project with no terminals removes the bottom group.
    rerender(<DockviewLayout {...props} bottomTabs={[]} />);
    expect(api.panels.some((p) => p.id.startsWith('bottom:'))).toBe(false);
    rerender(<DockviewLayout {...props} bottomTabs={tabs} />);

    expect(lastAddOptions(api, 'bottom:one').initialHeight).toBe(520);
  });
});

describe('DockviewLayout keeps a left width per sidebar mode', () => {
  beforeEach(() => {
    localStorage.clear();
    dockviewMock.api = createMockDockviewApi();
    dockviewMock.readyCalled = false;
  });

  const threads = { storageKey: 'dockview.left_width', defaultWidth: 240 };
  const factory = { storageKey: 'dockview.left_width.factory', defaultWidth: 560 };
  const props = { left: <div />, center: <div /> };

  function leftEdge() {
    return dockviewMock.api!.getEdgeGroup('left') as MockDockviewGroup;
  }

  /** The user drags the sidebar's sash: dockview reports the group's new width
   *  through its dimension event only (no layout-change event). */
  function drag(width: number) {
    const group = leftEdge();
    group.width = width;
    for (const call of group.onDidDimensionsChange.mock.calls) {
      (call[0] as (e: { width: number; height: number }) => void)({ width, height: 600 });
    }
  }

  // Regression: a dragged width was lost when switching between the thread
  // list and the factory, because the sash drag fires no layout change.
  test('each mode comes back at the width it was dragged to', () => {
    const { rerender } = render(<DockviewLayout {...props} leftWidthMode={threads} />);
    drag(310);

    rerender(<DockviewLayout {...props} leftWidthMode={factory} />);
    expect(leftEdge().setSize).toHaveBeenLastCalledWith({ width: 560 });
    drag(820);

    rerender(<DockviewLayout {...props} leftWidthMode={threads} />);
    expect(leftEdge().setSize).toHaveBeenLastCalledWith({ width: 310 });

    rerender(<DockviewLayout {...props} leftWidthMode={factory} />);
    expect(leftEdge().setSize).toHaveBeenLastCalledWith({ width: 820 });
    expect(localStorage.getItem('dockview.left_width')).toBe('310');
    expect(localStorage.getItem('dockview.left_width.factory')).toBe('820');
  });

  // Regression: dockview lays the grid out proportionally, so dragging the
  // left sidebar's sash also moved the right pane's sash.
  test('the right pane keeps its width when the sidebar is resized; the center absorbs it', async () => {
    render(<DockviewLayout {...props} leftWidthMode={threads} right={<div />} rightPaneOpen />);
    const api = dockviewMock.api!;
    const right = api.panels.find((panel) => panel.id === 'right')!.group;
    const center = api.getPanel('center').group as MockDockviewGroup;
    right.width = 400;
    center.width = 900;
    // The left grows by 60; dockview scales the grid down, the right with it.
    drag(leftEdge().width + 60);
    right.width = 380;
    center.width = 860;
    await Promise.resolve();
    expect(right.width).toBe(400);
    expect(center.width).toBe(840);
  });

  test('the collapsed strip is not saved as a width', () => {
    render(<DockviewLayout {...props} leftWidthMode={threads} />);
    leftEdge().isCollapsed.mockReturnValue(true);
    drag(40);
    expect(localStorage.getItem('dockview.left_width')).toBeNull();
  });
});
