import type { IDockviewHeaderActionsProps } from 'dockview-react';
import { AppWindow, type LucideIcon, PanelRightClose, PictureInPicture2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { dockPanelBack, floatDockPanel, isPopoutDockId, popOutDockPanel } from './popout-dock';

/**
 * The header buttons of a group whose active tab is the browser or a side dock
 * (Desktop, Files, Factory lanes). In the layout: float it above the layout
 * (a window inside the page) or open it in its own OS window. Out of it: put
 * it back where it was.
 */
export function DockPopoutButton({
  activePanel,
  containerApi,
  group,
  location,
}: Pick<IDockviewHeaderActionsProps, 'activePanel' | 'containerApi' | 'group' | 'location'>) {
  const { t } = useTranslation();
  if (!activePanel || !isPopoutDockId(activePanel.id)) return null;
  const panelId = activePanel.id;
  const inGrid = (location ?? group.api.location).type === 'grid';
  return (
    <div className="flex h-full items-center gap-0.5 pr-1">
      {inGrid ? (
        <>
          <DockAction
            icon={AppWindow}
            label={t('dock.float', 'Float above the layout')}
            testId={`dock-float-${panelId}`}
            onClick={() => floatDockPanel(containerApi, panelId)}
          />
          <DockAction
            icon={PictureInPicture2}
            label={t('dock.popout', 'Open in a new window')}
            testId={`dock-popout-${panelId}`}
            onClick={() => void popOutDockPanel(containerApi, panelId)}
          />
        </>
      ) : (
        <DockAction
          icon={PanelRightClose}
          label={t('dock.popoutReturn', 'Back to the layout')}
          testId={`dock-return-${panelId}`}
          onClick={() => dockPanelBack(containerApi, panelId)}
        />
      )}
    </div>
  );
}

function DockAction({
  icon: Icon,
  label,
  testId,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  testId: string;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="strip"
          aria-label={label}
          onClick={onClick}
          data-testid={testId}
        >
          <Icon className="icon-sm" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
