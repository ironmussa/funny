import {
  type AutomationCheck,
  DEFAULT_AUTOMATION_PLACE,
  type RepoAutomation,
} from '@funny/shared/contracts/automations';
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { MessageContent } from '@/components/thread/MessageContent';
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

import { AgentBadges } from './AutomationRow';
import { promptMarkdown } from './prompt-text';
import { scheduleLabel } from './schedule-label';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="settings-label">{label}</p>
      {children}
    </div>
  );
}

/** One line of what the file says: its label, and its value beside it. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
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
        <p className="flex items-start gap-1.5 text-xs">
          <TriangleAlert className="icon-sm text-status-warning mt-px shrink-0" />
          {t('repoAutomations.dialog.covers')}
        </p>
      )}
    </div>
  );
}

/** The file it comes from, with a link to it. */
function FilePath({ path, url }: Pick<RepoAutomation, 'path' | 'url'>) {
  if (!url) return <span className="font-mono text-xs break-all">{path}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-xs break-all hover:underline"
      data-testid="repo-automation-dialog-file"
    >
      {path}
      <ExternalLink className="icon-xs text-muted-foreground ml-1 inline" />
    </a>
  );
}

/** Where it will run, beside the place approved before when that changed. */
function PlaceReview({ automation }: { automation: RepoAutomation }) {
  const { t } = useTranslation();
  const place = automation.definition?.runs_in ?? DEFAULT_AUTOMATION_PLACE;
  const before = automation.approvedPlace;
  return (
    <Fact label={t('automationPlace.title')}>
      <p data-testid="repo-automation-place">
        {before !== undefined && before !== place
          ? t('repoAutomations.dialog.placeChanged', {
              before: t(`automationPlace.${before}`),
              now: t(`automationPlace.${place}`),
            })
          : t(`automationPlace.${place}`)}
      </p>
      <p className="text-muted-foreground text-xs">{t(`automationPlace.${place}Hint`)}</p>
    </Fact>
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
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { definition, awaitsApproval, path, url } = automation;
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
        className="flex max-h-[90vh] max-w-2xl flex-col"
        // Not the link to the file, which comes first, nor the button that approves.
        initialFocus={cancelRef}
        data-testid="repo-automation-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {t(`repoAutomations.dialog.${awaitsApproval ? 'approve' : 'turnOn'}`, {
              name: definition.name,
            })}
          </DialogTitle>
          <DialogDescription>{t('repoAutomations.dialog.runsAs')}</DialogDescription>
        </DialogHeader>
        {/* The one part that scrolls: the title and the buttons stay in view. */}
        <div className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6">
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-2 text-sm">
            <Fact label={t('repoAutomations.dialog.schedule')}>
              {scheduleLabel(t, i18n.language, definition.schedule)}
            </Fact>
            <Fact label={t('repoAutomations.dialog.agent')}>
              <span className="flex flex-wrap gap-1">
                <AgentBadges a={definition} />
              </span>
            </Fact>
            <PlaceReview automation={automation} />
            <Fact label={t('repoAutomations.dialog.file')}>
              <FilePath path={path} url={url} />
            </Fact>
            {definition.skill && (
              <Fact label={t('repoAutomations.dialog.skill')}>
                <span className="font-mono text-xs break-all">{definition.skill}</span>
              </Fact>
            )}
          </dl>
          <CheckReview automation={automation} />
          <Field label={t('repoAutomations.dialog.prompt')}>
            <div className="rounded-md border p-3" data-testid="repo-automation-prompt">
              <MessageContent content={promptMarkdown(definition.prompt)} />
            </div>
          </Field>
        </div>
        <DialogFooter>
          <Button
            ref={cancelRef}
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
