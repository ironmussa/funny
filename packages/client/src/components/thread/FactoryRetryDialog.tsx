/**
 * Retrying factory runs, one (a card's menu) or several (the board's
 * selection), and the confirmation a retry needs when the earlier attempt of
 * a run left unsaved work in its worktree.
 *
 * Each run is retried on its own. The ones the server refuses for unsaved
 * work are retried nowhere yet: they are collected and named together in ONE
 * dialog, with what each worktree holds. Confirming retries all of them with
 * `discardUnsaved`; cancelling leaves them as they were. The runs that had
 * nothing to discard have already gone back in flight.
 */
import type { FactoryRun, FactoryUnsavedWorktree } from '@funny/shared/contracts/factory';
import type { DomainError } from '@funny/shared/errors';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { retryFactoryRun } from '@/data/factory/actions';
import i18n from '@/i18n/config';
import { metric } from '@/lib/telemetry';
import { toastError } from '@/lib/toast-error';

/** A run to retry, with the project it belongs to. */
interface FactoryRetryTarget {
  projectId: string;
  run: Pick<FactoryRun, 'id' | 'issueNumber' | 'issueTitle'>;
}

/** A run whose retry waits for the member to agree to discard its worktrees' work. */
interface BlockedRetry extends FactoryRetryTarget {
  worktrees: FactoryUnsavedWorktree[];
}

interface RetryBatch {
  blocked: BlockedRetry[];
  errors: DomainError[];
}

async function retryEach(
  targets: readonly FactoryRetryTarget[],
  discardUnsaved: boolean,
): Promise<RetryBatch> {
  const results = await Promise.all(
    targets.map((target) =>
      retryFactoryRun(target.projectId, target.run.id, discardUnsaved).map((result) => ({
        target,
        result,
      })),
    ),
  );
  const batch: RetryBatch = { blocked: [], errors: [] };
  for (const outcome of results) {
    if (outcome.isErr()) batch.errors.push(outcome.error);
    else if (outcome.value.result.outcome === 'unsaved-work') {
      batch.blocked.push({ ...outcome.value.target, worktrees: outcome.value.result.worktrees });
    }
  }
  metric('factory.retry', targets.length, {
    unit: '1',
    attributes: {
      discardUnsaved: String(discardUnsaved),
      blocked: String(batch.blocked.length),
      failed: String(batch.errors.length),
    },
  });
  // One toast for the batch, not one per run.
  if (batch.errors[0]) toastError(batch.errors[0], 'factory');
  const retried = targets.length - batch.errors.length - batch.blocked.length;
  if (retried > 0) {
    toast.success(
      i18n.t('factory.toast.retriedCount', {
        count: retried,
        defaultValue: '{{count}} runs retried',
      }),
    );
  }
  return batch;
}

/** The last segment of a worktree path: the rest is the same for every run. */
function worktreeName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function BlockedRunList({ blocked }: { blocked: readonly BlockedRetry[] }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-2" data-testid="factory-discard-retry-list">
      {blocked.map(({ run, worktrees }) => (
        <li key={run.id} data-testid={`factory-discard-retry-run-${run.id}`}>
          <div className="font-medium">
            {run.issueNumber === null
              ? (run.issueTitle ?? run.id.slice(0, 8))
              : `#${run.issueNumber}${run.issueTitle ? ` ${run.issueTitle}` : ''}`}
          </div>
          <ul className="text-muted-foreground">
            {worktrees.map((worktree) => (
              <li key={worktree.worktreePath}>
                <WithTooltip label={worktree.worktreePath} variant="mono">
                  <span className="font-mono">{worktreeName(worktree.worktreePath)}</span>
                </WithTooltip>
                {': '}
                {t(
                  'factory.discardRetryCounts',
                  '{{files}} uncommitted file(s), {{commits}} unpushed commit(s)',
                  { files: worktree.dirtyFileCount, commits: worktree.unpushedCommitCount },
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * `retry(targets)` retries the runs; `dialog` is the discard confirmation, to
 * render where it outlives the menu or selection that started the retry.
 */
export function useFactoryRetry() {
  const { t } = useTranslation();
  const [blocked, setBlocked] = useState<BlockedRetry[]>([]);
  const [discarding, setDiscarding] = useState(false);

  const retry = useCallback((targets: readonly FactoryRetryTarget[]) => {
    if (targets.length === 0) return;
    void retryEach(targets, false).then((batch) => setBlocked(batch.blocked));
  }, []);

  const confirm = () => {
    setDiscarding(true);
    void retryEach(blocked, true).then(() => {
      setDiscarding(false);
      setBlocked([]);
    });
  };

  const dialog = (
    <ConfirmDialog
      open={blocked.length > 0}
      onOpenChange={(open) => {
        if (!open && !discarding) setBlocked([]);
      }}
      title={t('factory.discardRetryTitle', 'Discard unsaved work and retry {{count}} run(s)?', {
        count: blocked.length,
      })}
      description={t(
        'factory.discardRetryBody',
        'The earlier attempt of these runs left work in its worktree. Retrying removes the worktree: its uncommitted changes are deleted. Commits stay on their branches.',
      )}
      warning={<BlockedRunList blocked={blocked} />}
      confirmLabel={t('factory.discardRetry', 'Discard and retry')}
      cancelLabel={t('common.cancel', 'Cancel')}
      variant="destructive"
      loading={discarding}
      onCancel={() => setBlocked([])}
      onConfirm={confirm}
    />
  );
  return { retry, dialog };
}
