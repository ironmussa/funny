import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { isBottomPanelId } from '@/components/dockview/layout-ids';
import { Button } from '@/components/ui/button';
import { findTool, type ToolId } from '@/lib/tool-panels/registry';
import { cn } from '@/lib/utils';

import { isRightWorkbenchPanelId, toolOfPanelId } from './workbench-controller';

/** The Dockview `tabComponent` id for workbench tool tabs (icon + title + close). */
export const TOOL_TAB_COMPONENT = 'tool-tab';

/**
 * The one tab renderer of the docks, workbench tools (openspec
 * `unified-tool-workbench`) and terminals alike (the layout's default tab):
 * shows the tool's catalog icon beside its title and a close control that
 * appears over the end of the title while the pointer is on the tab (`data-tab-close`, globals.css).
 */
export function WorkbenchToolTab({ api, params }: IDockviewPanelHeaderProps<{ toolId?: ToolId }>) {
  const [title, setTitle] = useState(() => api.title ?? '');

  useEffect(() => {
    const sub = api.onDidTitleChange((e) => setTitle(e.title));
    return () => sub.dispose();
  }, [api]);

  const toolId = isBottomPanelId(api.id)
    ? 'terminal'
    : (params?.toolId ?? toolOfPanelId(api.id)?.toolId);
  const tool = toolId ? findTool(toolId) : undefined;
  const Icon = tool?.icon ?? Plus;

  return (
    <div
      // `dv-funny-right-tab` marks the workbench's groups for globals.css (their
      // left border): Dockview renders the panels' content outside the group.
      className={cn(
        'relative flex h-full items-center gap-1.5 select-none',
        isRightWorkbenchPanelId(api.id) && 'dv-funny-right-tab',
      )}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          api.close();
        }
      }}
    >
      <Icon className="icon-xs shrink-0" aria-hidden="true" />
      <span className="truncate">{title}</span>
      <Button
        variant="muted"
        size="icon-3xs"
        tabIndex={-1}
        data-tab-close
        data-testid={`workbench-tab-close-${api.id}`}
        aria-label={`Close ${title}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          api.close();
        }}
      >
        <X className="icon-xs" />
      </Button>
    </div>
  );
}
