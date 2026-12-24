import { PanelLeft, PanelLeftClose, PanelRight, PanelRightClose } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { toggleWorkbench } from '@/components/workbench/workbench-controller';
import { useActiveView } from '@/hooks/use-active-view';
import { viewHasNavigator } from '@/lib/views/registry';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

/**
 * The global sidebar's toolbar: shows or hides the left pane (the view's
 * navigator, e.g. the thread list) and the right workbench (openspec
 * `unified-tool-workbench`, Ctrl+Alt+B). The views' headers have no such
 * buttons. A button is disabled in a view without that pane.
 */
export function PaneToggles() {
  const { t } = useTranslation();
  const activeView = useActiveView();
  const navigatorHidden = useNavigatorStore((s) => s.hidden);
  const toggleNavigator = useNavigatorStore((s) => s.toggle);
  const workbenchEnabled = useWorkbenchStore((s) => s.enabled);
  const workbenchShown = useWorkbenchStore((s) => s.shown);

  const hasNavigator = viewHasNavigator(activeView.def);
  const hasWorkbench = workbenchEnabled && activeView.def.kind === 'composed';

  const leftLabel = navigatorHidden
    ? t('sidebar.showNavigator', 'Show sidebar')
    : t('sidebar.hideNavigator', 'Hide sidebar');
  const LeftIcon = navigatorHidden ? PanelLeft : PanelLeftClose;
  const rightLabel = workbenchShown
    ? t('workbench.hide', 'Hide tools')
    : t('workbench.show', 'Show tools');
  const RightIcon = workbenchShown ? PanelRightClose : PanelRight;

  return (
    <SidebarMenu data-testid="app-sidebar-pane-toggles">
      <SidebarMenuItem>
        <SidebarMenuButton
          variant="muted"
          tooltip={leftLabel}
          aria-label={leftLabel}
          aria-pressed={!navigatorHidden}
          disabled={!hasNavigator}
          onClick={toggleNavigator}
          data-testid="navigator-toggle"
        >
          <LeftIcon />
          <span>{leftLabel}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          variant="muted"
          tooltip={`${rightLabel} (Ctrl+Alt+B)`}
          aria-label={rightLabel}
          aria-pressed={workbenchShown}
          disabled={!hasWorkbench}
          onClick={toggleWorkbench}
          data-testid="workbench-toggle"
        >
          <RightIcon />
          <span>{rightLabel}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
