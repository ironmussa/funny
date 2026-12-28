import {
  type AutomationCheck,
  DEFAULT_AUTOMATION_PLACE,
  type RepoAutomation,
} from '@funny/shared/contracts/automations';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { turnOnRepoAutomation } from '@/data/automations/actions';

import { unwrappedPrompt } from './prompt-text';
import { scheduleLabel } from './schedule-label';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="settings-label">{label}</p>
      {children}
    </div>
  );
}

/** A check as its owner approves it: the exact command, its exit codes and its time. */
function CheckText({
  check,
  none,
  testId,
}: {
  check: AutomationCheck | null | undefined;
  /** What to say when there is no check. */
  none: string;
  testId: string;
}) {
  const { t } = useTranslation();
  if (!check) {
    return (
      <p className="text-muted-foreground text-xs" data-testid={testId}>
        {none}
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <pre
        className="bg-muted max-h-40 overflow-auto rounded-md p-2 font-mono text-xs break-all whitespace-pre-wrap"
        data-testid={testId}
      >
        {check.command}
      </pre>
      <p className="text-muted-foreground text-xs">
        {t('automationCheck.exitCodes')}: {check.findings_exit_codes.join(', ')} ·{' '}
        {t('automationCheck.timeout')}: {check.timeout_minutes}
      </p>
    </div>
  );
}

/** The check that is about to run, beside the one approved before when it changed. */
function CheckReview({ automation }: { automation: RepoAutomation }) {
  const { t } = useTranslation();
  const { awaitsApproval, approvedCheck, definition } = automation;
  return (
    <div className="space-y-2">
      {/* Undefined: nothing says what was approved, so nothing is claimed. */}
      {approvedCheck !== undefined && (
        <Field label={t('repoAutomations.dialog.before')}>
          <CheckText
            check={approvedCheck}
            none={t('repoAutomations.dialog.hadNone')}
            testId="repo-automation-check-before"
          />
        </Field>
      )}
      <Field label={t(`repoAutomations.dialog.${awaitsApproval ? 'now' : 'check'}`)}>
        <CheckText
          check={definition?.check}
          none={t('repoAutomations.dialog.noCheck')}
          testId="repo-automation-check"
        />
      </Field>
      {definition?.check && (
        <Alert variant="warning">
          <AlertDescription size="xs">{t('repoAutomations.dialog.covers')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** Where it will run, beside the place approved before when that changed. */
function PlaceReview({ automation }: { automation: RepoAutomation }) {
  const { t } = useTranslation();
  const place = automation.definition?.runs_in ?? DEFAULT_AUTOMATION_PLACE;
  const before = automation.approvedPlace;
  return (
    <Field label={t('automationPlace.title')}>
      <p className="text-sm" data-testid="repo-automation-place">
        {before !== undefined && before !== place
          ? t('repoAutomations.dialog.placeChanged', {
              before: t(`automationPlace.${before}`),
              now: t(`automationPlace.${place}`),
            })
          : t(`automationPlace.${place}`)}
      </p>
      <p className="text-muted-foreground text-xs">{t(`automationPlace.${place}Hint`)}</p>
    </Field>
  );
}

interface RepoAutomationDialogProps {
  automation: RepoAutomation;
  onClose: () => void;
}

/** What a member turns on, or approves again once its check changed. */
export function RepoAutomationDialog({ automation, onClose }: RepoAutomationDialogProps) {
  const { t, i18n } = useTranslation();
  const [saving, setSaving] = useState(false);
  const { definition, awaitsApproval, path } = automation;
  if (!definition) return null;

  const confirm = async () => {
    setSaving(true);
    // Refused (it changed, or another member has it): the list shows how it is now.
    await turnOnRepoAutomation(automation);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto"
        data-testid="repo-automation-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {t(`repoAutomations.dialog.${awaitsApproval ? 'approve' : 'turnOn'}`, {
              name: definition.name,
            })}
          </DialogTitle>
          <DialogDescription>
            <span className="font-mono">{path}</span>
            {!awaitsApproval && <> · {t('repoAutomations.dialog.runsAs')}</>}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('repoAutomations.dialog.schedule')}>
              <p className="text-sm">{scheduleLabel(t, i18n.language, definition.schedule)}</p>
            </Field>
            <PlaceReview automation={automation} />
          </div>
          <CheckReview automation={automation} />
          {definition.skill && (
            <Field label={t('repoAutomations.dialog.skill')}>
              <p className="font-mono text-xs">{definition.skill}</p>
            </Field>
          )}
          <Field label={t('repoAutomations.dialog.prompt')}>
            <p className="bg-muted max-h-60 overflow-auto rounded-md p-2 text-xs leading-relaxed break-words whitespace-pre-wrap">
              {unwrappedPrompt(definition.prompt)}
            </p>
          </Field>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            data-testid="repo-automation-cancel"
            onClick={onClose}
          >
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            loading={saving}
            data-testid="repo-automation-confirm"
            onClick={() => void confirm()}
          >
            {t(`repoAutomations.dialog.${awaitsApproval ? 'confirmApprove' : 'confirmOn'}`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
