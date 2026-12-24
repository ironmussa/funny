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

import { getScheduleLabel } from './automation-form';
import { RepoAutomationDialog } from './RepoAutomationDialog';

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

interface RowActionsProps {
  automation: RepoAutomation;
  onOpen: () => void;
  onDuplicate: (automation: RepoAutomation) => void;
}

function RepoRowActions({ automation, onOpen, onDuplicate }: RowActionsProps) {
  const { t } = useTranslation();
  const { id, url, removed, definition, automationId, awaitsApproval, canTurnOff } = automation;
  return (
    <div className="flex shrink-0 items-center gap-1">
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

function RepoAutomationRow(props: RowActionsProps) {
  const { t } = useTranslation();
  const { id, path, error, definition } = props.automation;
  return (
    <div
      className="settings-item-card flex items-center justify-between gap-3"
      data-testid={`repo-automation-${id}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">
            {definition?.name ?? path.split('/').at(-1)}
          </span>
          {definition && (
            <Badge size="xs" variant="subtle">
              {getScheduleLabel(definition.schedule)}
            </Badge>
          )}
          {definition && <StateBadge automation={props.automation} />}
          {error && (
            <Badge size="xs" variant="error">
              {t('repoAutomations.invalid')}
            </Badge>
          )}
        </div>
        <p className="text-muted-foreground mt-0.5 truncate font-mono text-xs">{path}</p>
        {error && (
          <p
            className="text-status-error mt-0.5 text-xs break-words"
            data-testid={`repo-automation-error-${id}`}
          >
            {error}
            {definition && <> — {t('repoAutomations.lastValid')}</>}
          </p>
        )}
      </div>
      <RepoRowActions {...props} />
    </div>
  );
}

interface RepoAutomationsProps {
  projectId: string;
  onDuplicate: (automation: RepoAutomation) => void;
}

/** The automations the project's repository defines, and who has each one on. */
export function RepoAutomations({ projectId, onDuplicate }: RepoAutomationsProps) {
  const { t } = useTranslation();
  const found = useRepoAutomations(projectId);
  const [checking, setChecking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  if (!found) return null;
  const { automations, checkedAt, error } = found;
  const open = automations.find((automation) => automation.id === openId);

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
      {automations.map((automation) => (
        <RepoAutomationRow
          key={automation.id}
          automation={automation}
          onOpen={() => setOpenId(automation.id)}
          onDuplicate={onDuplicate}
        />
      ))}
      {open && <RepoAutomationDialog automation={open} onClose={() => setOpenId(null)} />}
    </section>
  );
}
