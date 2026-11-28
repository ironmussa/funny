import { PanelLeftClose, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { OrgSwitcher } from '@/components/OrgSwitcher';
import { Button } from '@/components/ui/button';
import { SidebarHeader, useSidebar } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

import { SidebarProjectPicker } from './SidebarProjectPicker';

/** Shortcuts appear only while the pointer is over the top bar. */
const HOVER_REVEAL = 'shrink-0 opacity-0 transition-opacity group-hover/header:opacity-100';

/**
 * Top of AppSidebar: the collapse button on the left, the organization
 * switcher, then the search shortcut. The automation inbox, the kanban board,
 * the factory queue, the grid and analytics open from the tool rail. Buttons
 * are hidden until hover.
 *
 * Extracted from Sidebar.tsx as part of the god-file split.
 */
export function SidebarTopBar() {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const { toggleSidebar } = useSidebar();

  return (
    <SidebarHeader className="group/header">
      <div className="flex items-center justify-between gap-0.5">
        <div className={HOVER_REVEAL}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="muted"
                size="icon-sm"
                tabIndex={-1}
                data-testid="sidebar-collapse"
                aria-label={t('sidebar.collapse', 'Collapse sidebar')}
                onClick={toggleSidebar}
              >
                <PanelLeftClose className="icon-base" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t('sidebar.collapse', 'Collapse sidebar')}
            </TooltipContent>
          </Tooltip>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-0.5 [&>*]:min-w-0 [&>*]:flex-1">
          <OrgSwitcher />
          <SidebarProjectPicker />
        </div>
        <div className={HOVER_REVEAL}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="muted"
                size="icon-sm"
                tabIndex={-1}
                data-testid="sidebar-search"
                aria-label={t('sidebar.search', 'Search')}
                onClick={() =>
                  navigate(
                    buildPath(scopedViewPath('/list', useSidebarProjectStore.getState().projectId)),
                  )
                }
              >
                <Search className="icon-base" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('sidebar.search', 'Search')}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </SidebarHeader>
  );
}
