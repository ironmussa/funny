import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';

import type { BottomTabSpec } from '@/components/dockview/types';
import { DockviewLayout, type WorkbenchToolsSpec } from '@/components/DockviewLayout';
import { Button } from '@/components/ui/button';
import { openTool } from '@/components/workbench/workbench-controller';
import { type ToolId, findTool } from '@/lib/tool-panels/registry';

function PanelPlaceholder({
  label,
  tone = 'center',
}: {
  label: string;
  tone?: 'left' | 'center' | 'right' | 'bottom' | 'browser';
}) {
  const toneClass =
    // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
    tone === 'left'
      ? 'bg-sidebar text-sidebar-foreground'
      : tone === 'right'
        ? 'bg-sidebar text-sidebar-foreground'
        : tone === 'bottom'
          ? 'bg-card text-foreground'
          : tone === 'browser'
            ? 'bg-muted text-foreground'
            : 'bg-background text-foreground';

  return (
    <div
      className={`flex h-full w-full items-center justify-center ${toneClass}`}
      data-testid={`dockview-placeholder-${tone}`}
    >
      <span className="text-muted-foreground text-sm">{label}</span>
    </div>
  );
}

/** The story's workbench: placeholder content for the git tools and the activity. */
const STORY_WORKBENCH: WorkbenchToolsSpec = {
  tools: ['changes', 'history', 'stash', 'prs', 'activity'],
  title: (toolId: ToolId) => findTool(toolId)?.titleFallback ?? toolId,
  newTabTitle: 'New tab',
  renderLauncher: () => <PanelPlaceholder label="New tab" tone="right" />,
  render: (toolId: ToolId) => (
    <PanelPlaceholder label={findTool(toolId)?.titleFallback ?? toolId} tone="right" />
  ),
};

const DEFAULT_STORY_TOOLS: ToolId[] = ['changes', 'history', 'stash', 'prs'];

function DockviewLayoutDemo({
  initialLeftOpen = true,
  initialTools = DEFAULT_STORY_TOOLS,
  initialBottomOpen = true,
  initialBrowserOpen = false,
}: {
  initialLeftOpen?: boolean;
  /** The workbench tools open at first. */
  initialTools?: ToolId[];
  initialBottomOpen?: boolean;
  initialBrowserOpen?: boolean;
}) {
  const [leftOpen, setLeftOpen] = useState(initialLeftOpen);
  const [bottomOpen, setBottomOpen] = useState(initialBottomOpen);
  const [browserOpen, setBrowserOpen] = useState(initialBrowserOpen);
  useEffect(() => {
    for (const tool of initialTools) openTool(tool);
  }, [initialTools]);
  const [activeBottomTab, setActiveBottomTab] = useState('term-1');

  const bottomTabs: BottomTabSpec[] = [
    {
      id: 'term-1',
      title: 'Bash 1',
      content: <PanelPlaceholder label="Terminal 1" tone="bottom" />,
    },
    {
      id: 'term-2',
      title: 'Bash 2',
      content: <PanelPlaceholder label="Terminal 2" tone="bottom" />,
    },
  ];

  return (
    <div className="flex h-[720px] w-full flex-col">
      <div className="border-border bg-card flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <Button
          size="sm"
          variant={leftOpen ? 'secondary' : 'outline'}
          data-testid="dockview-story-toggle-left"
          onClick={() => setLeftOpen((v) => !v)}
        >
          Sidebar
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="dockview-story-open-changes"
          onClick={() => openTool('changes')}
        >
          Changes
        </Button>
        <Button
          size="sm"
          variant={bottomOpen ? 'secondary' : 'outline'}
          data-testid="dockview-story-toggle-bottom"
          onClick={() => setBottomOpen((v) => !v)}
        >
          Terminal
        </Button>
        <Button
          size="sm"
          variant={browserOpen ? 'secondary' : 'outline'}
          data-testid="dockview-story-toggle-browser"
          onClick={() => setBrowserOpen((v) => !v)}
        >
          Browser
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <DockviewLayout
          left={<PanelPlaceholder label="Sidebar" tone="left" />}
          center={<PanelPlaceholder label="Thread / Chat" tone="center" />}
          workbench={STORY_WORKBENCH}
          bottomTabs={bottomTabs}
          activeBottomTab={activeBottomTab}
          onActiveBottomTabChange={setActiveBottomTab}
          onBottomTabClose={(id) => {
            if (activeBottomTab === id) {
              setActiveBottomTab(bottomTabs.find((t) => t.id !== id)?.id ?? '');
            }
          }}
          bottomPaneOpen={bottomOpen}
          browser={<PanelPlaceholder label="Browser annotator" tone="browser" />}
          browserOpen={browserOpen}
          onBrowserClose={() => setBrowserOpen(false)}
          leftPaneOpen={leftOpen}
          initialLeftWidth={240}
          initialRightWidth={360}
          initialBottomHeight={220}
          initialBrowserWidth={420}
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Layout/DockviewLayout',
  component: DockviewLayoutDemo,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Phase-0 spike for the Dockview workspace shell. Drag splitters, toggle panes with the toolbar, and verify light/dark theming via Storybook controls.',
      },
    },
  },
  tags: ['autodocs'],
  decorators: [
    (Story) => {
      try {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('dockview.')) localStorage.removeItem(key);
        }
      } catch {
        // ignore — private mode / blocked storage
      }
      return <Story />;
    },
  ],
} satisfies Meta<typeof DockviewLayoutDemo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Default IDE layout: sidebar + chat + review tabs + terminal strip. */
export const Default: Story = {};

/** No tool open — the center column fills the space. */
export const ReviewClosed: Story = {
  args: { initialTools: [] },
};

/** Collapsed sidebar — left edge group fully hidden. */
export const SidebarCollapsed: Story = {
  args: { initialLeftOpen: false },
};

/** Terminal strip hidden — chat fills the center column. */
export const TerminalHidden: Story = {
  args: { initialBottomOpen: false },
};

/** A single tool tab (Activity) in the workbench. */
export const SingleRightPanel: Story = {
  args: { initialTools: ['activity'] },
};

/** Browser annotator panel open between center and review. */
export const WithBrowserPanel: Story = {
  args: { initialBrowserOpen: true },
};
