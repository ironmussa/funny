import { useTranslation } from 'react-i18next';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { useActiveView } from '@/hooks/use-active-view';
import { getTerminalScope } from '@/hooks/use-terminal-scope';
import { useToolContext } from '@/hooks/use-tool-context';
import { openScopeTerminal } from '@/lib/open-terminal-tab';
import type { ToolDef } from '@/lib/tool-panels/registry';
import { useSettingsStore } from '@/stores/settings-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { launcherGroups } from './tool-launcher-groups';
import {
  closeWorkbenchPanel,
  isWorkbenchTool,
  openTool,
  toolOfPanelId,
} from './workbench-controller';

/**
 * How the launcher's search matches a tool: its title contains the search, or
 * one of its keywords starts with it. cmdk's default fuzzy match took "act"
 * for History (a·c·t across "graph commits").
 */
function matchTool(title: string, search: string, keywords?: string[]): number {
  const query = search.trim().toLowerCase();
  if (!query) return 1;
  if (title.toLowerCase().includes(query)) return 1;
  return keywords?.some((keyword) => keyword.toLowerCase().startsWith(query)) ? 0.5 : 0;
}

/**
 * A New tab (openspec `unified-tool-workbench`): a search box and the tools
 * this view offers for the open thread or project. Choosing one turns this tab
 * into it, or focuses it when it is a singleton already open.
 */
export function ToolLauncher({ panelId }: { panelId: string }) {
  const { t } = useTranslation();
  const groups = launcherGroups(useToolContext(), useActiveView().def);
  const openPanelIds = useWorkbenchStore((s) => s.openPanelIds);
  const openToolIds = new Set(openPanelIds.map((id) => toolOfPanelId(id)?.toolId));

  const choose = (tool: ToolDef) => {
    if (isWorkbenchTool(tool.id)) {
      openTool(tool.id, { replace: panelId });
      return;
    }
    // A tool that still opens through its own store (side docks, terminal, tests).
    if (tool.id === 'terminal') {
      // A new terminal each time (multi-instance), as a tab of the workbench.
      const scope = getTerminalScope();
      if (scope.scopeId) {
        openScopeTerminal(
          { ...scope, scopeId: scope.scopeId },
          useSettingsStore.getState().terminalShell,
          'right',
        );
        useTerminalStore.getState().setPanelVisible(scope.scopeId, true);
      }
    } else {
      openTool(tool.id);
    }
    closeWorkbenchPanel(panelId);
  };

  return (
    <div className="bg-background flex h-full w-full justify-center overflow-auto p-6">
      <Command
        filter={matchTool}
        className="h-fit w-full max-w-md"
        onKeyDown={(event) => {
          if (event.key === 'Escape') closeWorkbenchPanel(panelId);
        }}
        data-testid="tool-launcher"
      >
        <CommandInput
          autoFocus
          placeholder={t('workbench.searchTools', 'Search tools…')}
          data-testid="tool-launcher-search"
        />
        <CommandList className="max-h-none">
          <CommandEmpty>{t('workbench.noTools', 'No tool matches')}</CommandEmpty>
          {groups.map(({ group, tools }) => (
            <CommandGroup key={group} heading={t(`workbench.groups.${group}`)}>
              {tools.map((tool) => {
                const Icon = tool.icon;
                const title = t(tool.titleKey, tool.titleFallback);
                const isOpen = tool.instances === 'singleton' && openToolIds.has(tool.id);
                return (
                  <CommandItem
                    key={tool.id}
                    value={title}
                    keywords={[tool.id, ...tool.keywords]}
                    onSelect={() => choose(tool)}
                    data-testid={`tool-launcher-item-${tool.id}`}
                  >
                    <Icon className="icon-base" />
                    <span className="flex-1">{title}</span>
                    {isOpen && (
                      <span className="text-muted-foreground text-compact">
                        {t('workbench.open', 'Open')}
                      </span>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
    </div>
  );
}
