import type { Automation } from '@funny/shared';
import { REPO_AUTOMATIONS_DIR, type RepoAutomation } from '@funny/shared/contracts/automations';
import { Copy, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { deleteAutomation } from '@/data/automations/actions';
import { checkRepository, turnOffRepoAutomation } from '@/data/automations/actions';
import { useRepoAutomations } from '@/data/automations/hooks';
import { timeAgo } from '@/lib/thread-utils';
import { useUIStore } from '@/stores/ui-store';

import {
  type AutomationStatus,
  isRepoAutomationOn,
  matchesRepoAutomation,
  repoAutomationName,
} from './automation-filter';
import { AgentBadges, AutomationLine, AutomationRunHistory, EnabledDot } from './AutomationRow';
import { RunHistoryAction, RunNowAction } from './AutomationRowActions';
import { RepoAutomationDialog } from './RepoAutomationDialog';
import type { AutomationRowContext } from './row-context';
import { scheduleLabel } from './schedule-label';

/** Who has it on, or why it does not run. */
function StateBadge({ automation }: { automation: RepoAutomation }) {
  const { t } = useTranslation();
  const { id, enabled, removed, awaitsApproval, owner } = automation;
  const testId = `repo-automation-state-${id}`;
  if (removed) {
    return (
      <Badge size="xs" variant="subtle" data-testid={testId}>
        {t('repoAutomations.removed')}
      </Badge>
    );
  }
  if (awaitsApproval) {
    return (
      <Badge size="xs" variant="warning" data-testid={testId}>
        {t('repoAutomations.awaitsApproval')}
      </Badge>
    );
  }
  if (!enabled || !owner) {
    return (
      <Badge size="xs" variant="subtle" data-testid={testId}>
        {t('repoAutomations.off')}
      </Badge>
    );
  }
  return (
    <Badge size="xs" variant="success" data-testid={testId}>
      {owner.isYou
        ? t('repoAutomations.onYou')
        : t('repoAutomations.onOther', { name: owner.name })}
    </Badge>
  );
}

/** Whether the caller may turn it on, or approve its changed check. */
function mayOpen({ definition, removed, enabled, awaitsApproval, owner }: RepoAutomation) {
  if (!definition || removed) return false;
  return !enabled || (awaitsApproval && owner?.isYou === true);
}

/** The run history and the actions this list shares with the automations made in funny. */
type RepoRowContext = Pick<
  AutomationRowContext,
  | 'runsAutomationId'
  | 'runs'
  | 'triggeringIds'
  | 'onTrigger'
  | 'onViewRuns'
  | 'onOpenThread'
  | 'onCloseRuns'
>;

interface RowActionsProps {
  automation: RepoAutomation;
  /** The caller's automation that runs it: absent unless they are its owner. */
  own: Automation | undefined;
  rows: RepoRowContext;
  onOpen: () => void;
  onDuplicate: (automation: RepoAutomation) => void;
}

/** What the caller does with their own runs of it; nothing unless they are its owner. */
function OwnRunActions({
  automation,
  own,
  rows,
}: Pick<RowActionsProps, 'automation' | 'own' | 'rows'>) {
  if (!own) return null;
  return (
    <>
      {/* The server starts no run while it is off or its check waits for approval. */}
      {automation.enabled && !automation.awaitsApproval && (
        <RunNowAction
          a={own}
          triggering={rows.triggeringIds.has(own.id)}
          onTrigger={rows.onTrigger}
        />
      )}
      <RunHistoryAction automationId={own.id} onViewRuns={rows.onViewRuns} />
    </>
  );
}

/** What is done with its file: open it, copy it, or delete what is left of a removed one. */
function FileActions({
  automation,
  onDuplicate,
}: Pick<RowActionsProps, 'automation' | 'onDuplicate'>) {
  const { t } = useTranslation();
  const { id, url, removed, definition, automationId } = automation;
  return (
    <>
      {url && (
        <TooltipIconButton
          size="icon-xs"
          variant="muted"
          tooltip={t('repoAutomations.openFile')}
          data-testid={`repo-automation-file-${id}`}
          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
        >
          <ExternalLink className="icon-sm" />
        </TooltipIconButton>
      )}
      {/* An automation made in funny has no skill: a copy would lose it. */}
      {definition && !definition.skill && (
        <TooltipIconButton
          size="icon-xs"
          variant="muted"
          tooltip={t('repoAutomations.duplicate')}
          data-testid={`repo-automation-duplicate-${id}`}
          onClick={() => onDuplicate(automation)}
        >
          <Copy className="icon-sm" />
        </TooltipIconButton>
      )}
      {removed && automationId && (
        <TooltipIconButton
          size="icon-xs"
          variant="muted-destructive"
          tooltip={t('repoAutomations.delete')}
          data-testid={`repo-automation-delete-${id}`}
          onClick={() => void deleteAutomation(automationId)}
        >
          <Trash2 className="icon-sm" />
        </TooltipIconButton>
      )}
    </>
  );
}

function RepoRowActions({ automation, own, rows, onOpen, onDuplicate }: RowActionsProps) {
  const { t } = useTranslation();
  const { id, awaitsApproval, canTurnOff } = automation;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <OwnRunActions automation={automation} own={own} rows={rows} />
      <FileActions automation={automation} onDuplicate={onDuplicate} />
      {canTurnOff && (
        <Button
          size="xs"
          variant="outline"
          data-testid={`repo-automation-turn-off-${id}`}
          onClick={() => void turnOffRepoAutomation(automation)}
        >
          {t('repoAutomations.turnOff')}
        </Button>
      )}
      {mayOpen(automation) && (
        <Button size="xs" data-testid={`repo-automation-turn-on-${id}`} onClick={onOpen}>
          {t(`repoAutomations.${awaitsApproval ? 'approve' : 'turnOn'}`)}
        </Button>
      )}
    </div>
  );
}

/** Its schedule, its agent, who has it on, and whether its file is valid. */
function RowBadges({ automation, own }: Pick<RowActionsProps, 'automation' | 'own'>) {
  const { t, i18n } = useTranslation();
  const { definition, error } = automation;
  return (
    <>
      {definition && (
        <Badge size="xs" variant="subtle">
          {scheduleLabel(t, i18n.language, definition.schedule)}
        </Badge>
      )}
      {own && <AgentBadges a={own} />}
      {definition && <StateBadge automation={automation} />}
      {error && (
        <Badge size="xs" variant="error">
          {t('repoAutomations.invalid')}
        </Badge>
      )}
    </>
  );
}

function RepoAutomationRow(props: RowActionsProps) {
  const { t } = useTranslation();
  const { own, rows } = props;
  const { id, path, error, definition } = props.automation;
  return (
    <div className="space-y-1">
      <AutomationLine
        automationId={props.automation.automationId}
        testId={`repo-automation-${id}`}
        dot={<EnabledDot enabled={isRepoAutomationOn(props.automation)} />}
        name={repoAutomationName(props.automation)}
        detail={path}
        mono
        badges={<RowBadges automation={props.automation} own={own} />}
        lastRunAt={own?.lastRunAt}
        actions={<RepoRowActions {...props} />}
      />
      {error && (
        <p
          className="text-status-error px-3 text-xs break-words"
          data-testid={`repo-automation-error-${id}`}
        >
          {error}
          {definition && <> — {t('repoAutomations.lastValid')}</>}
        </p>
      )}
      {own && rows.runsAutomationId === own.id && (
        <AutomationRunHistory
          runs={rows.runs}
          onOpenThread={(threadId) => rows.onOpenThread(own, threadId)}
          onClose={rows.onCloseRuns}
        />
      )}
    </div>
  );
}

interface RepoAutomationRowsProps {
  automations: RepoAutomation[];
  /** The caller's automations: the ones the repository defines show their runs here. */
  own: Automation[];
  rows: RepoRowContext;
  onDuplicate: (automation: RepoAutomation) => void;
}

/**
 * The automation whose dialog is open: the one the user picked in its row, or
 * the one the settings were opened to review, while its change still waits for
 * their approval.
 */
function useOpenAutomation(automations: RepoAutomation[]) {
  const [openId, setOpenId] = useState<string | null>(null);
  const reviewId = useUIStore((s) =>
    s.settingsOpen && s.settingsAutomation?.review ? s.settingsAutomation.id : null,
  );
  const picked = automations.find((automation) => automation.id === openId);
  const toReview = automations.find(
    (automation) =>
      reviewId !== null &&
      automation.automationId === reviewId &&
      automation.awaitsApproval &&
      mayOpen(automation),
  );
  const close = () => {
    setOpenId(null);
    useUIStore.getState().clearSettingsAutomation();
  };
  return { open: picked ?? toReview, pick: setOpenId, close };
}

/** The rows of the automations a repository defines, and the dialog that turns one on. */
export function RepoAutomationRows({
  automations,
  own,
  rows,
  onDuplicate,
}: RepoAutomationRowsProps) {
  const { open, pick, close } = useOpenAutomation(automations);
  return (
    <>
      {automations.map((automation) => (
        <RepoAutomationRow
          key={automation.id}
          automation={automation}
          own={own.find((a) => a.id === automation.automationId)}
          rows={rows}
          onOpen={() => pick(automation.id)}
          onDuplicate={onDuplicate}
        />
      ))}
      {open && <RepoAutomationDialog automation={open} onClose={close} />}
    </>
  );
}

interface RepoAutomationsProps {
  projectId: string;
  /** The caller's automations: the ones the repository defines show their runs here. */
  automations: Automation[];
  /** Lists only the ones with this text in their name, file or prompt. */
  search?: string;
  /** Lists only the ones that are on, or off. */
  status?: AutomationStatus;
  rows: RepoRowContext;
  onDuplicate: (automation: RepoAutomation) => void;
}

/** The automations the project's repository defines, and who has each one on. */
export function RepoAutomations({
  projectId,
  automations: own,
  search = '',
  status = 'all',
  rows,
  onDuplicate,
}: RepoAutomationsProps) {
  const { t } = useTranslation();
  const found = useRepoAutomations(projectId);
  const [checking, setChecking] = useState(false);
  if (!found) return null;
  const { automations, checkedAt, error } = found;
  const listed = automations.filter((automation) =>
    matchesRepoAutomation(automation, { search, status }),
  );

  const checkNow = async () => {
    setChecking(true);
    await checkRepository(projectId);
    setChecking(false);
  };
  return (
    <section className="space-y-2" data-testid="repo-automations">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium">{t('repoAutomations.title')}</h3>
          <p className="text-muted-foreground text-xs">
            {t('repoAutomations.description', { folder: REPO_AUTOMATIONS_DIR })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-muted-foreground text-xs" data-testid="repo-automations-checked">
            {checkedAt
              ? t('repoAutomations.checkedAt', { time: timeAgo(checkedAt, t) })
              : t('repoAutomations.never')}
          </span>
          <Button
            size="xs"
            variant="outline"
            gap="snug"
            loading={checking}
            data-testid="repo-automations-check"
            onClick={() => void checkNow()}
          >
            {!checking && <RefreshCw className="icon-xs" />}
            {t(`repoAutomations.${checking ? 'checking' : 'checkNow'}`)}
          </Button>
        </div>
      </div>
      {error && (
        <p className="text-status-warning text-xs" data-testid="repo-automations-error">
          {error}
        </p>
      )}
      {automations.length === 0 && !error && checkedAt && (
        <p className="text-muted-foreground text-xs">{t('repoAutomations.empty')}</p>
      )}
      {automations.length > 0 && listed.length === 0 && (
        <p className="text-muted-foreground text-xs">{t('automationInbox.noAutomationMatch')}</p>
      )}
      <RepoAutomationRows automations={listed} own={own} rows={rows} onDuplicate={onDuplicate} />
    </section>
  );
}
