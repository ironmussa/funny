/** One Escape closes a popup, also while a tooltip inside it is open. */
import { describe, expect, test, vi } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { renderWithProviders } from '../../helpers/render';

const tip = (
  <Tooltip defaultOpen>
    <TooltipTrigger data-testid="trigger">Chip</TooltipTrigger>
    <TooltipContent data-testid="tip">Tip</TooltipContent>
  </Tooltip>
);

async function pressEscape(ui: ReactElement) {
  renderWithProviders(ui);
  await waitFor(() => expect(screen.queryByTestId('tip') !== null).toBe(true));
  await act(async () => {
    fireEvent.keyDown(screen.getByTestId('trigger'), { key: 'Escape' });
  });
}

describe('Escape with a tooltip open', () => {
  test('closes the dialog around it', async () => {
    const onOpenChange = vi.fn();
    await pressEscape(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          {tip}
        </DialogContent>
      </Dialog>,
    );
    expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([false]);
  });

  test('keeps a dialog that refuses Escape', async () => {
    const onOpenChange = vi.fn();
    await pressEscape(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
          <DialogTitle>Title</DialogTitle>
          {tip}
        </DialogContent>
      </Dialog>,
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('closes an alert dialog', async () => {
    const onAlert = vi.fn();
    await pressEscape(
      <AlertDialog open onOpenChange={onAlert}>
        <AlertDialogContent>
          <AlertDialogTitle>Title</AlertDialogTitle>
          {tip}
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(onAlert.mock.calls.map(([open]) => open)).toEqual([false]);
  });

  test('closes a sheet', async () => {
    const onSheet = vi.fn();
    await pressEscape(
      <Sheet open onOpenChange={onSheet}>
        <SheetContent>
          <SheetTitle>Title</SheetTitle>
          {tip}
        </SheetContent>
      </Sheet>,
    );
    expect(onSheet.mock.calls.map(([open]) => open)).toEqual([false]);
  });

  test('closes the popover around it, not the dialog around both', async () => {
    const onDialog = vi.fn();
    const onPopover = vi.fn();
    await pressEscape(
      <Dialog open onOpenChange={onDialog}>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <Popover open onOpenChange={onPopover}>
            <PopoverTrigger>Open</PopoverTrigger>
            <PopoverContent>{tip}</PopoverContent>
          </Popover>
        </DialogContent>
      </Dialog>,
    );
    expect(onPopover.mock.calls).toEqual([[false]]);
    expect(onDialog).not.toHaveBeenCalled();
  });
});
