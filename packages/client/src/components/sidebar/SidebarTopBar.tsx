import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { SidebarHeader } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

/**
 * Top of the thread list: the search shortcut, shown on hover. The project,
 * the organization, the views, the preferences and the user are in the global
 * sidebar (openspec `composed-views`), and nothing collapses the thread list.
 */
export function SidebarTopBar() {
  const { t } = useTranslation();
  const navigate = useStableNavigate();

  return (
    <SidebarHeader className="group/header">
      <div className="flex items-center justify-end">
        <div className="shrink-0 opacity-0 transition-opacity group-hover/header:opacity-100">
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
                    buildPath(
                      scopedViewPath('/list', useSidebarProjectStore.getState().projectIds),
                    ),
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
