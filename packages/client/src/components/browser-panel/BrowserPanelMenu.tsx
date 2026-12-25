import { EllipsisVertical, Trash2 } from 'lucide-react';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

/**
 * The browser panel's ⋮ menu: actions used rarely enough to stay out of the
 * URL bar. Clearing the persistent profile (cookies, logins, site data) asks
 * for confirmation; ending one session is the control bar's Stop button.
 */
export function BrowserPanelMenu() {
  const clearBrowserProfile = useBrowserPanelStore((s) => s.clearBrowserProfile);
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-xs"
            tabIndex={-1}
            aria-label="Browser options"
            data-testid="browser-panel-menu"
          >
            <EllipsisVertical className="icon-base" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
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
