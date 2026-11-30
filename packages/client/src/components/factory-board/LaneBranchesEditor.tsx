/**
 * Edit the branches of ONE lane from the "Factory lanes" dock: the branch it
 * starts from and syncs with, and the branch "Finish lane" merges it into.
 * Only this lane changes; the factory's "Merge into" / "Finish into" settings
 * do not. Empty goes back to them. A new base is taken only while the lane is
 * not being synced, and its next sync brings it in.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import type { SetFactoryLaneBranchesInput } from '@funny/shared/contracts/factory-lane-branches';
import { Pencil } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { setFactoryLaneBranches } from '@/data/factory/actions';
import { toastError } from '@/lib/toast-error';

/** The branches the form changes: each only when it differs from the lane's own. */
export type LaneBranchesChange = Pick<SetFactoryLaneBranchesInput, 'baseBranch' | 'finishBranch'>;

/** What the form sends: only the fields that changed (empty: back to the factory's setting). */
export function laneBranchesChange(
  lane: Pick<FactoryQueueLane, 'baseBranch' | 'finishBranch'>,
  base: string,
  finish: string,
): LaneBranchesChange {
  const change: LaneBranchesChange = {};
  if (base.trim() !== (lane.baseBranch ?? '')) change.baseBranch = base.trim();
  if (finish.trim() !== (lane.finishBranch ?? '')) change.finishBranch = finish.trim();
  return change;
}

export function LaneBranchesEditor({ lane, testKey }: { lane: FactoryQueueLane; testKey: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [base, setBase] = useState(lane.baseBranch ?? '');
  const [finish, setFinish] = useState(lane.finishBranch ?? '');
  const [saving, setSaving] = useState(false);
  // A finished lane, or one whose final pull request is open, keeps its branches.
  if (lane.state !== 'active' || lane.finishPrNumber !== null) return null;
  const baseLocked = lane.syncState !== 'idle';
  const label = t('factoryView.laneEditBranches', 'Edit branches');

  const onOpenChange = (next: boolean) => {
    if (next) {
      setBase(lane.baseBranch ?? '');
      setFinish(lane.finishBranch ?? '');
    }
    setOpen(next);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const change = laneBranchesChange(lane, baseLocked ? (lane.baseBranch ?? '') : base, finish);
    if (change.baseBranch === undefined && change.finishBranch === undefined) {
      setOpen(false);
      return;
    }
    setSaving(true);
    void setFactoryLaneBranches({ projectId: lane.projectId, name: lane.name, ...change })
      .map((result) => {
        toast.success(
          result.baseChanged
            ? t(
                'settings.projectFactoryLaneBaseChanged',
                'Lane {{name}} now syncs with {{branch}}: its next sync brings it in',
                {
                  name: lane.name,
                  branch:
                    result.baseBranch ?? t('settings.projectFactoryLaneMergeInto', 'Merge into'),
                },
              )
            : t('settings.projectFactoryLaneBranchesSaved', 'Branches of lane {{name}} saved', {
                name: lane.name,
              }),
        );
        setOpen(false);
      })
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => setSaving(false),
        () => setSaving(false),
      );
  };

  // With no branch of its own, the lane follows the factory: show what that resolves to.
  const basePlaceholder = lane.baseBranch
    ? t('settings.projectFactoryLaneMergeInto', 'Merge into')
    : (lane.resolvedBaseBranch ?? t('settings.projectFactoryLaneMergeInto', 'Merge into'));
  const finishPlaceholder = lane.finishBranch
    ? t('settings.projectFactoryLaneFinishBranch', 'Finish into')
    : (lane.resolvedFinishBranch ?? t('settings.projectFactoryLaneFinishBranch', 'Finish into'));

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="icon-xs"
              aria-label={label}
              data-testid={`factory-view-lane-edit-branches-${testKey}`}
            >
              <Pencil className="icon-xs" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-72">
        <form className="flex flex-col gap-3" onSubmit={save}>
          <p className="text-muted-foreground">
            {t(
              'factoryView.laneEditBranchesHint',
              'Only this lane changes. Empty follows the factory setting.',
            )}
          </p>
          <label className="flex flex-col gap-1">
            <span className="font-medium">
              {t('settings.projectFactoryLaneBase', 'Starts from and syncs with')}
            </span>
            <Input
              value={base}
              placeholder={basePlaceholder}
              disabled={saving || baseLocked}
              onChange={(e) => setBase(e.target.value)}
              data-testid={`factory-view-lane-base-input-${testKey}`}
            />
            {baseLocked && (
              <span className="text-muted-foreground">
                {t(
                  'settings.projectFactoryLaneBaseLocked',
                  'The base can change only while the lane is not being synced',
                )}
              </span>
            )}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">
              {t('settings.projectFactoryLaneFinishInto', 'Finishes into')}
            </span>
            <Input
              value={finish}
              placeholder={finishPlaceholder}
              disabled={saving}
              onChange={(e) => setFinish(e.target.value)}
              data-testid={`factory-view-lane-finish-input-${testKey}`}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={saving}
              onClick={() => setOpen(false)}
              data-testid={`factory-view-lane-branches-cancel-${testKey}`}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="submit"
              size="xs"
              disabled={saving}
              data-testid={`factory-view-lane-branches-save-${testKey}`}
            >
              {t('common.save', 'Save')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
