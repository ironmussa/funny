import { EllipsisVertical, Monitor, Trash2, Tv } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

/**
 * The browser panel's ⋮ menu: actions used rarely enough to stay out of the
 * URL bar. Switching the desktop app's native page to the streamed frames is
 * an escape hatch (a blank or misplaced native view), offered only while this
 * window hosts the page. Clearing the persistent profile (cookies, logins,
 * site data) asks for confirmation; ending one session is the control bar's
 * Stop button.
 */
export function BrowserPanelMenu({ canSwitchPresentation }: { canSwitchPresentation: boolean }) {
  const clearBrowserProfile = useBrowserPanelStore((s) => s.clearBrowserProfile);
  const preferStreamed = useBrowserPanelStore((s) => s.preferStreamed);
  const setPreferStreamed = useBrowserPanelStore((s) => s.setPreferStreamed);
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            tabIndex={-1}
            aria-label="Browser options"
            data-testid="browser-panel-menu"
          >
            <EllipsisVertical className="icon-base" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          {canSwitchPresentation && (
            <>
              <DropdownMenuItem
                onSelect={() => setPreferStreamed(!preferStreamed)}
                data-testid="browser-panel-presentation-toggle"
              >
                {preferStreamed ? <Monitor className="icon-sm" /> : <Tv className="icon-sm" />}
                {preferStreamed ? 'Show the native page' : 'Show the streamed view'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setConfirmClear(true)}
            data-testid="browser-panel-clear-profile"
          >
            <Trash2 className="icon-sm" />
            Clear browser profile…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent data-testid="browser-panel-clear-profile-dialog">
          <DialogHeader>
            <DialogTitle>Clear browser profile?</DialogTitle>
            <DialogDescription>
              Closes every browser session on your runner and deletes its cookies, logins and site
              data. Agents and you will need to sign in to sites again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmClear(false)}
              data-testid="browser-panel-clear-profile-cancel"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmClear(false);
                void clearBrowserProfile();
              }}
              data-testid="browser-panel-clear-profile-confirm"
            >
              Clear profile
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
