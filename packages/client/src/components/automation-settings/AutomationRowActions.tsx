import type { Automation } from '@funny/shared';
import { FolderGit2, History, MoreVertical, Pencil, Play, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { WithTooltip } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';

import { SaveToRepositoryDialog } from './SaveToRepositoryDialog';

export function RunNowAction({
  a,
  triggering,
  onTrigger,
}: {
  a: Automation;
  /** The request is waiting for the server's answer. */
  triggering: boolean;
  onTrigger: (a: Automation) => void;
}) {
  const { t } = useTranslation();
  return (
    <TooltipIconButton
      variant="muted"
      aria-label={t('automationRow.runNow')}
      aria-busy={triggering}
      tooltip={t(`automationRow.${triggering ? 'starting' : 'runNow'}`)}
      disabled={triggering}
      data-testid={`automation-run-${a.id}`}
      onClick={() => onTrigger(a)}
    >
      {triggering ? <Spinner size="sm" /> : <Play className="icon-sm" />}
    </TooltipIconButton>
  );
}

export function RunHistoryAction({
  automationId,
  onViewRuns,
}: {
  automationId: string;
  onViewRuns: (automationId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <TooltipIconButton
      variant="muted"
      aria-label={t('automationRow.history')}
      tooltip={t('automationRow.history')}
      data-testid={`automation-history-${automationId}`}
      onClick={() => onViewRuns(automationId)}
    >
      <History className="icon-sm" />
    </TooltipIconButton>
  );
}

/** The menu at the end of a row's actions: what is not done every day. */
export function RowMenu({ testId, children }: { testId: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="muted"
          size="icon-xs"
          aria-label={t('automationRow.more')}
          data-testid={testId}
        >
          <MoreVertical className="icon-sm" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether it is on, and what turns it on or off: the same control in every row. */
export function EnabledSwitch({
  name,
  enabled,
  hint,
  disabled,
  testId,
  onToggle,
}: {
  name: string;
  enabled: boolean;
  /** What the tooltip says in place of what a click does: why it cannot be changed. */
  hint?: string;
  disabled?: boolean;
  testId: string;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <WithTooltip label={hint ?? t(`repoAutomations.${enabled ? 'turnOff' : 'turnOn'}`)}>
      {/* A disabled switch gets no pointer: the span keeps its tooltip. */}
      <span className="flex shrink-0 items-center">
        <Switch
          checked={enabled}
          disabled={disabled}
          aria-label={name}
          data-testid={testId}
          onCheckedChange={onToggle}
        />
      </span>
    </WithTooltip>
  );
}

/** Edit, save as a file and delete: only for an automation made in funny. */
function OwnAutomationMenu({
  a,
  onEdit,
  onDelete,
}: {
  a: Automation;
  onEdit: (a: Automation) => void;
  onDelete: (a: Automation) => void;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  return (
    <>
      <RowMenu testId={`automation-menu-${a.id}`}>
        <DropdownMenuItem data-testid={`automation-edit-${a.id}`} onClick={() => onEdit(a)}>
          <Pencil />
          {t('automationRow.edit')}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid={`automation-save-to-repository-${a.id}`}
          onClick={() => setSaving(true)}
        >
          <FolderGit2 />
          {t('repoAutomations.save.action')}
        </DropdownMenuItem>
        <DropdownMenuItem data-testid={`automation-delete-${a.id}`} onClick={() => onDelete(a)}>
          <Trash2 />
          {t('common.delete')}
        </DropdownMenuItem>
      </RowMenu>
      {saving && <SaveToRepositoryDialog automation={a} onClose={() => setSaving(false)} />}
    </>
  );
}

interface AutomationRowActionsProps {
  a: Automation;
  onTrigger: (a: Automation) => void;
  onToggleEnabled: (a: Automation) => void;
  onViewRuns: (automationId: string) => void;
  onEdit: (a: Automation) => void;
  onDelete: (a: Automation) => void;
  /** The run-now request is waiting for the server's answer. */
  triggering: boolean;
}

export function AutomationRowActions({
  a,
  onTrigger,
  onToggleEnabled,
  onViewRuns,
  onEdit,
  onDelete,
  triggering,
}: AutomationRowActionsProps) {
  const { t } = useTranslation();
  // One of the repository is turned on where its check is shown (RepoAutomations).
  const onlyInRepository = a.source === 'repo' && !a.enabled;
  return (
    <>
      <RunNowAction a={a} triggering={triggering} onTrigger={onTrigger} />
      <RunHistoryAction automationId={a.id} onViewRuns={onViewRuns} />
      {(a.source ?? 'ui') === 'ui' && (
        <OwnAutomationMenu a={a} onEdit={onEdit} onDelete={onDelete} />
      )}
      <EnabledSwitch
        name={a.name}
        enabled={a.enabled}
        disabled={onlyInRepository}
        hint={onlyInRepository ? t('repoAutomations.badge') : undefined}
        testId={`automation-toggle-${a.id}`}
        onToggle={() => onToggleEnabled(a)}
      />
    </>
  );
}
