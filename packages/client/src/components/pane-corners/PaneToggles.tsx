import {
  type LucideIcon,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  PanelRightClose,
} from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toggleWorkbench } from '@/components/workbench/workbench-controller';
import { useActiveView } from '@/hooks/use-active-view';
import { cn } from '@/lib/utils';
import { type ActiveView, boardViewOf, showsNavigator } from '@/lib/views/registry';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { type PaneCorner, watchCorner } from './corner-clearance';

/** A toggle at a top corner of its parent (which is positioned), over the header there. */
function CornerToggle({
  corner,
  icon: Icon,
  label,
  shortcut,
  shown,
  opaque,
  onClick,
  testId,
}: {
  corner: PaneCorner;
  icon: LucideIcon;
  label: string;
  shortcut?: string;
  /** Whether the pane this button toggles is shown. */
  shown: boolean;
  /** Covers what is under it: a grid column scrolled halfway out has its header's middle here. */
  opaque: boolean;
  onClick: () => void;
  testId: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const region = ref.current?.parentElement;
    return region ? watchCorner(region, corner) : undefined;
  }, [corner]);

  return (
    <div
      ref={ref}
      className={cn(
        // One pixel under the headers' height (`h-10`), whose bottom border stays whole. After the
        // boards (`z-30`) in the page, so over them; under dialogs and popovers (`z-50`).
        'absolute top-0 z-30 flex h-[calc(2.5rem-1px)] w-10 items-center justify-center',
        corner === 'left' ? 'left-0' : 'right-0',
        opaque && 'bg-background',
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="muted"
            size="icon-sm"
            aria-label={label}
            aria-pressed={shown}
            onClick={onClick}
            data-testid={testId}
          >
            <Icon className="icon-base" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{shortcut ? `${label} (${shortcut})` : label}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** Whether the view has a left pane to hide now: a board that fills the window has none beside it. */
function hasLeftPane(view: ActiveView): boolean {
  const popupBoard = view.def.kind === 'composed' && view.def.threadInPopup;
  return showsNavigator(view) && !view.boardFillsWindow && !popupBoard;
}

/**
 * The buttons that show or hide the left pane (the view's navigator, e.g. the
 * thread list) and the right workbench (openspec `unified-tool-workbench`,
 * Ctrl+Alt+B), at the top left and top right corners of the views' area. They
 * are drawn once, over the headers, so a button stays where it was when its
 * pane hides. The header under one makes room for it (`corner-clearance.ts`).
 * A view without a pane has no button for it.
 */
export function PaneToggles() {
  const { t } = useTranslation();
  const activeView = useActiveView();
  const navigatorHidden = useNavigatorStore((s) => s.hidden);
  const toggleNavigator = useNavigatorStore((s) => s.toggle);
  const workbenchEnabled = useWorkbenchStore((s) => s.enabled);
  const workbenchShown = useWorkbenchStore((s) => s.shown);
  // A board's header does not scroll under the button, and a popup dims it.
  const headersScroll = boardViewOf(activeView) === null;

  return (
    <>
      {hasLeftPane(activeView) && (
        <CornerToggle
          corner="left"
          icon={navigatorHidden ? PanelLeft : PanelLeftClose}
          label={
            navigatorHidden
              ? t('sidebar.showNavigator', 'Show sidebar')
              : t('sidebar.hideNavigator', 'Hide sidebar')
          }
          shown={!navigatorHidden}
          opaque={navigatorHidden && headersScroll}
          onClick={toggleNavigator}
          testId="navigator-toggle"
        />
      )}
      {workbenchEnabled && activeView.def.kind === 'composed' && (
        <CornerToggle
          corner="right"
          icon={workbenchShown ? PanelRightClose : PanelRight}
          label={
            workbenchShown ? t('workbench.hide', 'Hide tools') : t('workbench.show', 'Show tools')
          }
          shortcut="Ctrl+Alt+B"
          shown={workbenchShown}
          opaque={!workbenchShown && headersScroll}
          onClick={toggleWorkbench}
          testId="workbench-toggle"
        />
      )}
    </>
  );
}
