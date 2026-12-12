import { useDockPanelVisible } from '@/components/dockview/panel-visibility';
import { TerminalTabContent } from '@/components/terminal/TerminalTabContent';
import { useTerminalStore } from '@/stores/terminal-store';

/**
 * A terminal opened as a workbench tab (openspec `unified-tool-workbench`):
 * the instance id is the terminal tab's id in `terminal-store`, so the same
 * session renders here or in the bottom area.
 */
export function WorkbenchTerminalTab({ instanceId }: { instanceId?: string }) {
  const tab = useTerminalStore((s) => s.tabs.find((t) => t.id === instanceId));
  const visible = useDockPanelVisible(true);
  if (!tab) return null;
  return <TerminalTabContent tab={tab} active={visible} panelVisible={visible} />;
}
