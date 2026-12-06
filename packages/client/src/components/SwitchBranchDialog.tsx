import { GitBranch } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

export interface SwitchBranchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentBranch: string;
  targetBranch: string;
  loading?: boolean;
  onSwitch: (strategy: 'stash' | 'carry') => void;
  onCancel: () => void;
}

const truncateBranch = (value: string, max = 40) =>
  value.length > max ? `${value.slice(0, max)}\u2026` : value;

export function SwitchBranchDialog({
  open,
  onOpenChange,
  currentBranch,
  targetBranch,
  loading,
  onSwitch,
  onCancel,
}: SwitchBranchDialogProps) {
  const { t } = useTranslation();
  const [strategy, setStrategy] = useState<'stash' | 'carry'>('stash');

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !loading) onCancel();
        onOpenChange(v);
      }}
    >
      <DialogContent className="max-w-md" data-testid="switch-branch-dialog">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <GitBranch className="icon-base" />
              {t('switchBranch.title', 'Switch branch')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('switchBranch.description', {
              branch: truncateBranch(currentBranch),
              defaultValue: `You have changes on ${truncateBranch(currentBranch)}. What would you like to do with them?`,
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="mt-2 space-y-2">
          {/* Option 1: Stash (leave changes on current branch) */}
          <button
            type="button"
            data-testid="switch-branch-stash"
            disabled={loading}
            onClick={() => setStrategy('stash')}
            className={cn(
              'w-full rounded-lg border p-3 text-left transition-colors',
              strategy === 'stash'
                ? 'border-primary bg-primary/10'
                : 'border-border hover:bg-accent/50',
              loading && 'cursor-not-allowed opacity-60',
            )}
          >
            <p className="text-foreground text-sm font-medium">
              {t('switchBranch.leaveChanges', {
                branch: truncateBranch(currentBranch),
                defaultValue: `Leave my changes on ${truncateBranch(currentBranch)}`,
              })}
            </p>
            <p className="text-muted-foreground mt-1.5 text-xs">
              {t(
                'switchBranch.leaveChangesDesc',
                'Your in-progress work will be stashed on this branch for you to return to later',
              )}
            </p>
          </button>

          {/* Option 2: Carry (bring changes to target branch) */}
          <button
            type="button"
            data-testid="switch-branch-carry"
            disabled={loading}
            onClick={() => setStrategy('carry')}
            className={cn(
              'w-full rounded-lg border p-3 text-left transition-colors',
              strategy === 'carry'
                ? 'border-primary bg-primary/10'
                : 'border-border hover:bg-accent/50',
              loading && 'cursor-not-allowed opacity-60',
            )}
          >
            <p className="text-foreground text-sm font-medium">
              {t('switchBranch.bringChanges', {
                branch: truncateBranch(targetBranch),
                defaultValue: `Bring my changes to ${truncateBranch(targetBranch)}`,
              })}
            </p>
            <p className="text-muted-foreground mt-1.5 text-xs">
              {t(
                'switchBranch.bringChangesDesc',
                'Your in-progress work will follow you to the new branch',
              )}
            </p>
          </button>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={onCancel}
            disabled={loading}
            data-testid="switch-branch-cancel"
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            onClick={() => onSwitch(strategy)}
            disabled={loading}
            data-testid="switch-branch-confirm"
          >
            {loading && <Spinner size="sm" className="mr-1.5" />}
            {t('switchBranch.switchButton', 'Switch branch')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
