/**
 * The actions that take the filters' place above the issues while some are
 * selected: mark, label and assign them, send the ones that can go to the
 * factory, and delete them all on GitHub after a confirmation. How many are
 * selected is said beside the select-all checkbox, on the same line.
 */
import type { IssueFilterOptions } from '@funny/shared';
import type { TFunction } from 'i18next';
import { Factory, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  IssuesFactorySendDialog,
  type IssueFactory,
} from '@/components/issues/IssueFactoryControls';
import { IssuesBulkActions } from '@/components/issues/IssuesBulkActions';
import { IssuesDeleteDialog } from '@/components/issues/IssuesDeleteDialog';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';

/** Why "Send to factory" is off, or null: no factory yet, or nothing open to send. */
function sendOffReason(t: TFunction, factory: IssueFactory, sendable: number[]): string | null {
  if (!factory.settings) {
    return t('factory.notConfigured', 'Set up the issue factory in the project settings first.');
  }
  return sendable.length === 0
    ? t('factory.nothingToSend', 'Only open issues can go to the factory.')
    : null;
}

/** "Send to factory", with how many of the selection can go and why it is off. */
function SendToFactoryButton({
  sendOff,
  sendableCount,
  selectedCount,
  onSend,
}: {
  sendOff: string | null;
  sendableCount: number;
  selectedCount: number;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  const partial = sendableCount > 0 && sendableCount < selectedCount;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events: the span keeps the tooltip. */}
        <span>
          <Button
            size="xs"
            onClick={onSend}
            disabled={sendOff !== null}
            data-testid="issues-selection-send-factory"
          >
            <Factory className="icon-xs" />
            {t('factory.send', 'Send to factory')}
            {partial ? ` (${sendableCount})` : ''}
          </Button>
        </span>
      </TooltipTrigger>
      {sendOff && <TooltipContent side="bottom">{sendOff}</TooltipContent>}
    </Tooltip>
  );
}

export function IssuesSelectionBar({
  projectId,
  factory,
  selected,
  sendable,
  labelsOf,
  options,
  onUpdated,
  onSent,
  onDeleted,
}: {
  projectId: string;
  factory: IssueFactory;
  /** Every selected issue (all of them can be deleted). */
  selected: number[];
  /** The selected issues that can go to the factory. */
  sendable: number[];
  /** The GitHub labels an issue of the list carries now. */
  labelsOf: (issueNumber: number) => string[];
  /** The repository's labels and assignable users. */
  options: IssueFilterOptions | null;
  /** The issues were marked, labelled or assigned. */
  onUpdated: () => void;
  /** The issues the factory accepted (they leave the selection). */
  onSent: (accepted: number[]) => void;
  /** The issues GitHub deleted (they leave the selection and the list). */
  onDeleted: (deleted: number[]) => void;
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const sendOff = sendOffReason(t, factory, sendable);

  return (
    <div
      // Takes the filters' place on the line above the issues.
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto text-xs *:shrink-0"
      data-testid="issues-selection-bar"
    >
      <IssuesBulkActions
        projectId={projectId}
        selected={selected}
        options={options}
        onUpdated={onUpdated}
      />
      <SendToFactoryButton
        sendOff={sendOff}
        sendableCount={sendable.length}
        selectedCount={selected.length}
        onSend={() => setSending(true)}
      />
      {/* Its icon only: with every action written out, a narrow pane cut it off. */}
      <WithTooltip label={t('issues.delete')}>
        <Button
          variant="destructive"
          size="icon-xs"
          onClick={() => setConfirming(true)}
          aria-label={t('issues.delete')}
          data-testid="issues-selection-delete"
        >
          <Trash2 className="icon-xs" />
        </Button>
      </WithTooltip>
      {factory.settings && sendable.length > 0 && (
        <IssuesFactorySendDialog
          open={sending}
          onOpenChange={setSending}
          projectId={projectId}
          settings={factory.settings}
          selected={sendable}
          labelsOf={labelsOf}
          onSent={onSent}
        />
      )}
      <IssuesDeleteDialog
        projectId={projectId}
        issueNumbers={selected}
        open={confirming}
        onOpenChange={setConfirming}
        onDeleted={onDeleted}
      />
    </div>
  );
}
