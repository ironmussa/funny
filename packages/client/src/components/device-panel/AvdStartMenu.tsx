import type { EmulatorStartOptions } from '@funny/shared/emulator-controls';
import { Eraser, MoreHorizontal, Snowflake } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTooltipMenu } from '@/hooks/use-tooltip-menu';
import { useEmulatorStartStore } from '@/stores/emulator-start-store';

/** The options every start takes from the menu: no window, save state. */
export function useEmulatorStartOptions(): EmulatorStartOptions {
  const headless = useEmulatorStartStore((state) => state.headless);
  const saveState = useEmulatorStartStore((state) => state.saveState);
  const options: EmulatorStartOptions = { saveState };
  // Unchecked, the runner decides: no window when it has no screen.
  if (headless) options.headless = true;
  return options;
}

/**
 * The "⋯" beside an AVD's Start: how emulators start (no window, save state,
 * kept on this device), and the one-off starts (cold boot, wipe data, which
 * asks first).
 */
export function AvdStartMenu({
  avd,
  alwaysCold,
  disabled,
  onStart,
}: {
  avd: string;
  /** Its own configuration always starts it cold: it can neither save nor load its state. */
  alwaysCold: boolean;
  disabled: boolean;
  /** Starts the AVD with these one-off options (the saved ones are added by the caller). */
  onStart: (avd: string, options: EmulatorStartOptions) => void;
}) {
  const { t } = useTranslation();
  const menu = useTooltipMenu();
  const headless = useEmulatorStartStore((state) => state.headless);
  const saveState = useEmulatorStartStore((state) => state.saveState);
  const setPreference = useEmulatorStartStore((state) => state.setPreference);
  const [confirmingWipe, setConfirmingWipe] = useState(false);
  const label = t('devicePanel.startOptions', 'Start options');

  return (
    <>
      <DropdownMenu {...menu.menuProps}>
        <Tooltip {...menu.tooltipProps}>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label={label}
                data-testid={`device-avd-menu-${avd}`}
              >
                <MoreHorizontal className="icon-xs" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top">{label}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" size="xs" {...menu.contentProps}>
          <DropdownMenuLabel size="xs">
            {t('devicePanel.everyStart', 'Every start')}
          </DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            size="xs"
            checked={headless}
            onCheckedChange={(checked) => setPreference('headless', checked === true)}
            data-testid="device-avd-option-headless"
          >
            {t('devicePanel.optionHeadless', 'No window of its own (only in funny)')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            size="xs"
            checked={saveState && !alwaysCold}
            disabled={alwaysCold}
            onCheckedChange={(checked) => setPreference('saveState', checked === true)}
            data-testid="device-avd-option-save-state"
          >
            {t('devicePanel.optionSaveState', 'Save its state when it stops')}
          </DropdownMenuCheckboxItem>
          {alwaysCold && (
            <p
              className="text-muted-foreground text-2xs max-w-64 px-1.5 pb-1"
              data-testid={`device-avd-always-cold-${avd}`}
            >
              {t(
                'devicePanel.alwaysColdHint',
                'This AVD always starts cold, so it cannot save its state. To change it, open Android Studio › Device Manager › Edit › Boot option: Quick boot.',
              )}
            </p>
          )}
          <DropdownMenuSeparator />
          {!alwaysCold && (
            <DropdownMenuItem
              size="xs"
              onClick={() => onStart(avd, { coldBoot: true })}
              data-testid={`device-avd-cold-boot-${avd}`}
            >
              <Snowflake />
              {t('devicePanel.coldBoot', 'Cold boot')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            size="xs"
            variant="destructive"
            onClick={() => setConfirmingWipe(true)}
            data-testid={`device-avd-wipe-${avd}`}
          >
            <Eraser />
            {t('devicePanel.wipeData', 'Wipe data and start…')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirmingWipe} onOpenChange={setConfirmingWipe}>
        <AlertDialogContent data-testid="device-avd-wipe-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('devicePanel.wipeTitle', 'Wipe the data of {{avd}}?', { avd })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'devicePanel.wipeHint',
                'It starts as a new phone: its apps, accounts and files are erased.',
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="device-avd-wipe-cancel">
              {t('common.cancel', 'Cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => onStart(avd, { wipeData: true })}
              data-testid="device-avd-wipe-confirm"
            >
              {t('devicePanel.wipeConfirm', 'Wipe and start')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
