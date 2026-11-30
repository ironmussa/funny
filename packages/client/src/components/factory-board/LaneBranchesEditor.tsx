/**
 * Edit the branches of ONE lane from the "Factory lanes" dock, in a dialog:
 * the branch it starts from and syncs with, and the branch "Finish lane"
 * merges it into. Each is a searchable branch dropdown that opens on the
 * lane's current choice; "Factory setting" (empty) follows the factory's
 * "Merge into" / "Finish into". Only this lane changes. A new base is taken
 * only while the lane is not being synced, and its next sync brings it in.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import type { SetFactoryLaneBranchesInput } from '@funny/shared/contracts/factory-lane-branches';
import { Pencil } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchPicker } from '@/components/SearchablePicker';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { setFactoryLaneBranches } from '@/data/factory/actions';
import { useDataQuery } from '@/data/hooks';
import { projectBranchesQuery } from '@/data/projects/branches';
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

/** The picker's "follow the factory" item; '' in the form. */
const FACTORY_SETTING = '__factory_setting__';

const NO_BRANCHES: string[] = [];

/** The repository's branches for the picker: the ones on origin first, then local ones. */
function useLaneBranchOptions(projectId: string) {
  const { data } = useDataQuery(projectBranchesQuery(projectId));
  const remote = data?.remoteBranches ?? NO_BRANCHES;
  const local = data?.branches ?? NO_BRANCHES;
  // The factory works on GitHub: the branches on origin first.
  return {
    remote,
    branches: [...new Set([...remote, ...local])],
    defaultBranch: data?.defaultBranch,
  };
}

/** A branch the lane can no longer change: shown as text, not as a picker. */
function LockedBranchValue({ text, testId }: { text: string; testId: string }) {
  return (
    <span
      className="border-input bg-muted/40 text-muted-foreground flex h-9 items-center rounded-md border px-3 text-xs"
      data-testid={testId}
    >
      {text}
    </span>
  );
}

/** One branch of the lane: a searchable dropdown of the repository's branches. */
function LaneBranchField({
  projectId,
  label,
  value,
  factoryLabel,
  factoryDetail,
  disabled,
  hint,
  onChange,
  testId,
}: {
  projectId: string;
  label: string;
  /** The chosen branch; '' follows the factory's setting. */
  value: string;
  factoryLabel: string;
  /** The branch the factory's setting resolves to now, when known. */
  factoryDetail: string | null;
  disabled: boolean;
  hint?: string;
  onChange: (branch: string) => void;
  testId: string;
}) {
  const { remote, branches, defaultBranch } = useLaneBranchOptions(projectId);
  const shownFactory = factoryDetail ? `${factoryLabel} (${factoryDetail})` : factoryLabel;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {disabled ? (
        <LockedBranchValue text={value || shownFactory} testId={testId} />
      ) : (
        <BranchPicker
          branches={branches}
          remoteBranches={remote}
          defaultBranch={defaultBranch}
          selected={value}
          onChange={(branch) => onChange(branch === FACTORY_SETTING ? '' : branch)}
          extraItems={[
            {
              key: FACTORY_SETTING,
              label: factoryLabel,
              detail: factoryDetail ?? undefined,
              isSelected: !value,
            },
          ]}
          placeholder={shownFactory}
          triggerClassName="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-xs hover:bg-accent/50"
          side="bottom"
          align="start"
          width="w-96"
          compact
          showCopy={false}
          testId={testId}
        />
      )}
      {hint && <span className="text-muted-foreground text-xs">{hint}</span>}
    </div>
  );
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

  const openEditor = () => {
    setBase(lane.baseBranch ?? '');
    setFinish(lane.finishBranch ?? '');
    setOpen(true);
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

  // With no branch of its own the lane follows the factory: show what that resolves to now.
  const factoryBase = lane.baseBranch ? null : lane.resolvedBaseBranch;
  const factoryFinish = lane.finishBranch ? null : lane.resolvedFinishBranch;
  const factoryLabel = t('factoryView.laneFactorySetting', 'Factory setting');

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="icon-xs"
            aria-label={label}
            onClick={openEditor}
            data-testid={`factory-view-lane-edit-branches-${testKey}`}
          >
            <Pencil className="icon-xs" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent
          className="max-w-md"
          data-testid={`factory-view-lane-branches-dialog-${testKey}`}
        >
          <form className="flex flex-col gap-4" onSubmit={save}>
            <DialogHeader>
              <DialogTitle>
                {t('factoryView.laneEditBranchesTitle', 'Branches of lane {{name}}', {
                  name: lane.name,
                })}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'factoryView.laneEditBranchesHint',
                  'Only this lane changes. Empty follows the factory setting.',
                )}
              </DialogDescription>
            </DialogHeader>
            <LaneBranchField
              projectId={lane.projectId}
              label={t('settings.projectFactoryLaneBase', 'Starts from and syncs with')}
              value={base}
              factoryLabel={factoryLabel}
              factoryDetail={factoryBase}
              disabled={saving || baseLocked}
              hint={
                baseLocked
                  ? t(
                      'settings.projectFactoryLaneBaseLocked',
                      'The base can change only while the lane is not being synced',
                    )
                  : undefined
              }
              onChange={setBase}
              testId={`factory-view-lane-base-input-${testKey}`}
            />
            <LaneBranchField
              projectId={lane.projectId}
              label={t('settings.projectFactoryLaneFinishInto', 'Finishes into')}
              value={finish}
              factoryLabel={factoryLabel}
              factoryDetail={factoryFinish}
              disabled={saving}
              onChange={setFinish}
              testId={`factory-view-lane-finish-input-${testKey}`}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setOpen(false)}
                data-testid={`factory-view-lane-branches-cancel-${testKey}`}
              >
                {t('common.cancel', 'Cancel')}
              </Button>
              <Button
                type="submit"
                disabled={saving}
                data-testid={`factory-view-lane-branches-save-${testKey}`}
              >
                {t('common.save', 'Save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
