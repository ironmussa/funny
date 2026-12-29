import type { Thread } from '@funny/shared';
import {
  worktreeActions,
  type WorktreeAction,
  type WorktreeState,
} from '@funny/shared/worktree-state';
import { FolderX } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { removeThreadFromGrid } from '@/components/live-columns/grid-thread-opener';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { archiveThread, moveThreadStage } from '@/data/threads/actions';
import { continueInNewWorktree, restoreWorktree } from '@/data/worktree-state/actions';
import { useMissingWorktreeState } from '@/data/worktree-state/hooks';
import { useContinueInNewThread } from '@/hooks/use-continue-in-new-thread';
import { useThreadById } from '@/lib/thread-selectors';
import { isReadOnlyThread } from '@/lib/thread-variant';
import { cleanupThreadActor } from '@/stores/thread-machine-bridge';

/**
 * In place of the composer of a thread whose worktree checkout is gone
 * (openspec `missing-worktree-state`): what is missing, what happened to the
 * work, and the actions its state allows. The conversation above stays
 * readable. It never says who or what removed the worktree.
 */

type NoticeThread = Pick<
  Thread,
  'id' | 'projectId' | 'title' | 'branch' | 'baseBranch' | 'stage' | 'readOnly'
>;

/**
 * A worktree action, moving the thread to `done` (a stage change, not a worktree
 * action), or continuing a read-only thread's work in one that can write.
 */
type NoticeAction = WorktreeAction | 'done' | 'new-thread';

/** The state's actions, with Done just before Archive unless the thread is already done. */
function noticeActions(state: WorktreeState, thread: NoticeThread): NoticeAction[] {
  const allowed = worktreeActions(state);
  // Reopening a read-only thread goes right after its new thread, archiving it last.
  const actions: NoticeAction[] = isReadOnlyThread(thread)
    ? allowed.toSorted((a, b) => Number(a === 'archive') - Number(b === 'archive'))
    : allowed;
  if (thread.stage === 'done') return actions;
  const archiveAt = actions.indexOf('archive');
  const at = archiveAt === -1 ? actions.length : archiveAt;
  return [...actions.slice(0, at), 'done', ...actions.slice(at)];
}

interface MissingWorktreeNoticeProps {
  thread: NoticeThread;
  /** The runner's answer; undefined while it is asked, or for a viewer who is not the owner. */
  state: WorktreeState | undefined;
  loading: boolean;
  failed: boolean;
  isOwner: boolean;
}

/** The i18n keys of each state's title and body, under `missingWorktree`. */
const TEXT_KEYS = {
  restorable: { title: 'restorable.title', body: 'restorable.body' },
  integrated: { title: 'integrated.title', body: 'integrated.body' },
  lostRecoverable: { title: 'lost.title', body: 'lost.recoverable' },
  lostGone: { title: 'lost.title', body: 'lost.gone' },
  unknown: { title: 'unknown.title', body: 'unknown.body' },
} satisfies Record<string, { title: string; body: string }>;

function textKeys(state: WorktreeState | undefined) {
  if (!state) return null;
  switch (state.state) {
    case 'lost':
      return TEXT_KEYS[state.recoverable ? 'lostRecoverable' : 'lostGone'];
    case 'present':
      return null;
    default:
      return TEXT_KEYS[state.state];
  }
}

function useNoticeText(thread: NoticeThread, state: WorktreeState | undefined) {
  const { t } = useTranslation();
  const keys = textKeys(state);
  if (!keys) return { title: t('missingWorktree.generic.title'), body: '' };
  const vars = {
    branch: state?.branch ?? thread.branch ?? '',
    base: state?.baseBranch ?? thread.baseBranch ?? t('missingWorktree.theBase'),
    sha: state?.headCommit?.slice(0, 8) ?? '',
  };
  // Its agent never changed anything: no work reached the base, and none was lost.
  if (isReadOnlyThread(thread)) {
    return { title: t('missingWorktree.generic.title'), body: t('missingWorktree.readOnly.body') };
  }
  return {
    title: t(`missingWorktree.${keys.title}`, vars),
    body: t(`missingWorktree.${keys.body}`, vars),
  };
}

/** Archiving removes the branch too: a branch or recoverable commits would be lost. */
function archiveLosesWork(state: WorktreeState | undefined): boolean {
  return state?.state === 'restorable' || (state?.state === 'lost' && state.recoverable);
}

function NoticeMessage({ thread, state, loading, failed, isOwner }: MissingWorktreeNoticeProps) {
  const { t } = useTranslation();
  const text = useNoticeText(thread, state);
  if (loading) {
    return (
      <p className="text-muted-foreground flex items-center gap-2">
        <Spinner size="3.5" aria-hidden />
        {t('missingWorktree.loading')}
      </p>
    );
  }
  const note = !isOwner
    ? t('missingWorktree.generic.ownerOnly')
    : failed && !state
      ? t('missingWorktree.generic.failed')
      : null;
  return (
    <>
      <p className="font-medium" data-testid="missing-worktree-title">
        {text.title}
      </p>
      {text.body && (
        <p className="text-muted-foreground" data-testid="missing-worktree-body">
          {text.body}
        </p>
      )}
      {note && <p className="text-muted-foreground">{note}</p>}
    </>
  );
}

/** What an action's button says: giving a read-only thread its worktree back only lets it answer. */
function actionLabelKey(action: NoticeAction, readOnly: boolean): string {
  if (action === 'new-thread') return 'readOnlyThread.continue';
  if (readOnly && (action === 'continue' || action === 'restore')) {
    return 'missingWorktree.readOnly.reopen';
  }
  return `missingWorktree.action.${action}`;
}

function NoticeActions({
  actions,
  readOnly,
  busy,
  onAction,
}: {
  actions: NoticeAction[];
  readOnly: boolean;
  busy: NoticeAction | null;
  onAction: (action: NoticeAction) => void;
}) {
  const { t } = useTranslation();
  if (actions.length === 0) return null;
  // The state's first worktree action stays the primary one; Done never is.
  const primary = actions.find((a) => a !== 'done');
  return (
    <div className="flex flex-wrap gap-2 pt-1">
      {actions.map((action) => (
        <Button
          key={action}
          size="sm"
          variant={action === primary ? 'default' : 'outline'}
          disabled={busy !== null}
          onClick={() => onAction(action)}
          data-testid={`missing-worktree-${action}`}
        >
          {busy === action && <Spinner size="3.5" className="mr-1" />}
          {t(actionLabelKey(action, readOnly))}
        </Button>
      ))}
    </div>
  );
}

/**
 * Restore, recover, continue and done run here; archive asks first. Done and
 * archive end the thread's work: on success its grid column closes and a toast
 * says what happened (a failure rolls back with its own toast).
 */
function useNoticeActions(thread: NoticeThread) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<NoticeAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const continueInNewThread = useContinueInNewThread(thread);

  const run = async (action: NoticeAction) => {
    if (action === 'archive') return setConfirmArchive(true);
    if (action === 'new-thread') return continueInNewThread?.();
    if (action === 'done') {
      setBusy('done');
      setError(null);
      const result = await moveThreadStage(thread.id, 'done');
      setBusy(null);
      if (result.isErr()) return;
      removeThreadFromGrid(thread.id);
      toast.success(t('missingWorktree.toast.done'));
      return;
    }
    setBusy(action);
    setError(null);
    const call = action === 'continue' ? continueInNewWorktree : restoreWorktree;
    const refused = await call(thread.id);
    setBusy(null);
    if (refused) setError(refused.friendlyMessage ?? refused.message);
  };

  const archive = async () => {
    setBusy('archive');
    const result = await archiveThread(thread.id);
    setBusy(null);
    setConfirmArchive(false);
    if (result.isErr()) return;
    cleanupThreadActor(thread.id);
    removeThreadFromGrid(thread.id);
    toast.success(t('missingWorktree.toast.archived'));
  };

  return {
    busy,
    error,
    confirmArchive,
    setConfirmArchive,
    run,
    archive,
    canContinueInNewThread: continueInNewThread !== null,
  };
}

export function MissingWorktreeNotice(props: MissingWorktreeNoticeProps) {
  const { t } = useTranslation();
  const { thread, state, isOwner } = props;
  const { busy, error, confirmArchive, setConfirmArchive, run, archive, canContinueInNewThread } =
    useNoticeActions(thread);
  const readOnly = isReadOnlyThread(thread);
  const actions = state && isOwner ? noticeActions(state, thread) : [];
  // The first one is the primary action. It needs no answer about the worktree.
  if (readOnly && canContinueInNewThread && !props.loading) actions.unshift('new-thread');
  const losesWork = archiveLosesWork(state);

  return (
    <div
      className="border-border bg-muted/40 border-t px-4 py-3"
      data-testid="missing-worktree-notice"
      data-state={state?.state ?? 'pending'}
    >
      <div className="flex items-start gap-3">
        <FolderX className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1 text-sm">
          <NoticeMessage {...props} />
          {error && (
            <p className="text-destructive" role="alert" data-testid="missing-worktree-error">
              {error}
            </p>
          )}
          <NoticeActions
            actions={actions}
            readOnly={readOnly}
            busy={busy}
            onAction={(a) => void run(a)}
          />
        </div>
      </div>
      <ConfirmDialog
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={t('missingWorktree.archiveConfirm.title')}
        description={t('missingWorktree.archiveConfirm.description')}
        warning={
          losesWork
            ? t('missingWorktree.archiveConfirm.warning', {
                branch: state?.branch ?? thread.branch ?? '',
              })
            : undefined
        }
        cancelLabel={t('common.cancel')}
        confirmLabel={t('missingWorktree.action.archive')}
        variant={losesWork ? 'destructive' : 'default'}
        loading={busy === 'archive'}
        onCancel={() => setConfirmArchive(false)}
        onConfirm={() => void archive()}
      />
    </div>
  );
}

/**
 * The composer, unless the thread's worktree checkout is gone: then the
 * notice. Reads the live thread row (its branch and path change on an action).
 */
export function MissingWorktreeGate({
  threadId,
  ownerId,
  selfUserId,
  children,
}: {
  threadId: string;
  ownerId: string;
  selfUserId: string | null;
  children: ReactNode;
}) {
  const row = useThreadById(threadId);
  const isOwner = ownerId === selfUserId;
  const view = useMissingWorktreeState(row, isOwner);
  if (!view.missing || !row) return children;
  return (
    <MissingWorktreeNotice
      thread={row}
      state={view.state}
      loading={view.loading}
      failed={view.failed}
      isOwner={isOwner}
    />
  );
}
