import { AlertTriangle } from 'lucide-react';
import { useRef, type ReactNode } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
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
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A node to show what it names (an issue, a pull request, a commit) as its chip. */
  title: ReactNode;
  description: ReactNode;
  /** Optional warning banner (e.g. worktree deletion warning); a node for a list of several. */
  warning?: ReactNode;
  /**
   * What to read before confirming, when it may be long: the dialog gets wider
   * and this part scrolls, so the title and the buttons stay in view.
   */
  details?: ReactNode;
  /** Label for the cancel button */
  cancelLabel?: string;
  /** Label for the confirm button */
  confirmLabel?: string;
  /** Button variant for the confirm action */
  variant?: 'default' | 'destructive';
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  warning,
  details,
  cancelLabel = 'Cancel',
  confirmLabel = 'Confirm',
  variant = 'destructive',
  loading,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {/* One column that may shrink: a long path in the text wraps instead of widening the dialog. */}
      <AlertDialogContent
        // Not a link inside `details`: focus there would open the list scrolled down to it.
        initialFocus={cancelRef}
        className={cn('grid-cols-[minmax(0,1fr)]', details ? 'max-w-2xl' : 'max-w-sm')}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {warning && (
          <Alert variant="warning">
            <AlertTriangle className="icon-base" />
            <AlertDescription size="xs" className="min-w-0 break-words">
              {warning}
            </AlertDescription>
          </Alert>
        )}
        {details && (
          <ScrollArea
            variant="muted-outline"
            edgeFade
            viewportProps={{ className: 'max-h-[50vh]' }}
            data-testid="confirm-dialog-details"
          >
            <div className="p-3">{details}</div>
          </ScrollArea>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            ref={cancelRef}
            data-testid="confirm-dialog-cancel"
            onClick={onCancel}
            disabled={loading}
          >
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="confirm-dialog-confirm"
            variant={variant}
            onClick={onConfirm}
            disabled={loading}
          >
            {loading && <Spinner />}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
