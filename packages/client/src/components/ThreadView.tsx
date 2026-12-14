import { FolderOpen, Rocket, Plus } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { WorktreeCreatedCard } from '@/components/worktree/WorktreeCreatedCard';
import { useProjects } from '@/data/projects/hooks';
import { useQueuedCount } from '@/data/queue/hooks';
import { useActiveThreadId } from '@/hooks/use-active-thread-id';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { forgetLastRoute } from '@/hooks/use-route-sync';
import { useSandboxRetry } from '@/hooks/use-sandbox-retry';
import { useSandboxSetupSteps } from '@/hooks/use-sandbox-setup-steps';
import { sandboxSetupFailed } from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useThreadCore, useThreadSelector } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { NewThreadInput } from './thread/NewThreadInput';
import { ThreadChatView } from './thread/ThreadChatView';
import { ThreadIdleStarter } from './thread/ThreadIdleStarter';
import {
  ThreadPreparationView,
  type PreparationMessageMetadata,
} from './thread/ThreadPreparationView';

export interface ThreadViewProps {
  /** Called once the primary route has enough data to paint its real view. */
  onReady?: () => void;
  /** A board fills the window over the center: with no thread, render nothing. */
  covered?: boolean;
}

/**
 * The compose form, keyed on `newThreadComposeId`: every new-thread request
 * opens a fresh form, even when the route does not change.
 */
function FreshNewThreadInput() {
  const composeId = useUIStore((s) => s.newThreadComposeId);
  return <NewThreadInput key={composeId} />;
}

/** The prompt (and its settings) NewThreadInput handed over with the navigation to the created thread. */
interface PendingPrompt {
  pendingPrompt?: string;
  pendingMetadata?: PreparationMessageMetadata;
}

/**
 * The prompt handed over by NewThreadInput so the conversation layout stays put
 * while the freshly created thread loads.
 */
function usePendingPrompt(): PendingPrompt {
  const location = useLocation();
  // SAFETY: the only navigation that sets router state on a thread route is finishCreatedThread in NewThreadInput, which passes { pendingPrompt, pendingMetadata }; any other entry has null state.
  return (location.state as PendingPrompt | null) ?? {};
}

/** Leaves the route of a thread that failed to load, for the start page. */
function useLeaveFailedThread(loadFailed: boolean): void {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (!loadFailed) return;
    // Otherwise the root path would restore this dead route on the next visit.
    forgetLastRoute(location.pathname);
    navigate('/', { replace: true });
  }, [loadFailed, location.pathname, navigate]);
}

/** No project to compose in: says to pick or add one, with the button that adds one. */
function AddProjectPrompt({ hasProjects }: { hasProjects: boolean }) {
  const { t } = useTranslation();
  const setAddProjectOpen = useUIStore((s) => s.setAddProjectOpen);
  return (
    <EmptyState
      icon={hasProjects ? Rocket : FolderOpen}
      title={hasProjects ? t('thread.selectOrCreate') : t('thread.addProjectFirst')}
      description={hasProjects ? t('thread.threadsRunParallel') : t('thread.addProjectDescription')}
      action={
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAddProjectOpen(true)}
          data-testid="thread-empty-add-project"
        >
          <Plus className="icon-sm" />
          {t('sidebar.addProject')}
        </Button>
      }
    />
  );
}

/**
 * The center with no thread open: the compose form (a quick chat, a project's
 * "+", or the selected project), else the prompt to pick or add a project.
 * ProjectHeader is rendered at the app shell level, so there is no header here.
 */
function NoThreadBody() {
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const newThreadProjectId = useUIStore((s) => s.newThreadProjectId);
  const newThreadIsScratch = useUIStore((s) => s.newThreadIsScratch);
  const projects = useProjects();
  // The scope in the URL may still name a project that was removed.
  const selectedProjectExists =
    !!selectedProjectId && projects.some((p) => p.id === selectedProjectId);
  if (newThreadIsScratch || newThreadProjectId || selectedProjectExists)
    return <FreshNewThreadInput />;
  return <AddProjectPrompt hasProjects={projects.length > 0} />;
}

/** A thread whose payload is still loading: its prompt when it was just created, else a spinner. */
function LoadingThreadBody({ pendingPrompt, pendingMetadata }: PendingPrompt) {
  const { t } = useTranslation();
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  if (pendingPrompt)
    return (
      <ThreadPreparationView
        prompt={pendingPrompt}
        metadata={pendingMetadata}
        projectId={selectedProjectId ?? undefined}
      />
    );
  return (
    <LoadingState testId="thread-loading-placeholder" label={t('common.preparing', 'Preparing…')} />
  );
}

/** The open thread dimmed under a spinner, while the payload of the thread in the URL loads. */
function SwitchingThread({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col" data-testid="thread-switching">
      {children}
      <div
        className="bg-background/40 pointer-events-none absolute inset-0 z-10 flex items-start justify-center pt-16"
        aria-hidden
      >
        <LoadingState fill={false} testId="thread-switching-spinner" />
      </div>
    </div>
  );
}

export function ThreadView({ onReady, covered = false }: ThreadViewProps = {}) {
  useMinuteTick(); // re-render every 60s so timeAgo stays fresh
  const activeThread = useThreadCore();
  // Which thread is active is the URL's call, not the async selectedThreadId.
  const urlThreadId = useActiveThreadId();
  // A thread that failed to load (deleted, no access, timeout) is treated as no
  // thread at all: the view falls back to the regular "select or add a project"
  // screen, and `useLeaveFailedThread` leaves the dead route.
  const loadFailed = useThreadStore((s) => !!urlThreadId && s.threadLoadFailedId === urlThreadId);
  const activeThreadId = loadFailed ? null : urlThreadId;
  const { pendingPrompt, pendingMetadata } = usePendingPrompt();

  useEffect(() => {
    if (!activeThreadId || activeThread) onReady?.();
  }, [activeThread, activeThreadId, onReady]);

  useLeaveFailedThread(loadFailed);

  if (!activeThreadId) {
    // A board fills the window over the center: a composer here would be built
    // (with its editor) each time a thread beside the board closes, unseen.
    if (covered) return null;
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <NoThreadBody />
      </div>
    );
  }

  if (!activeThread) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <LoadingThreadBody pendingPrompt={pendingPrompt} pendingMetadata={pendingMetadata} />
      </div>
    );
  }

  const threadBody = <ThreadBody activeThread={activeThread} pendingMetadata={pendingMetadata} />;

  if (activeThread.id !== activeThreadId) return <SwitchingThread>{threadBody}</SwitchingThread>;

  return <div className={cn('flex h-full min-w-0 flex-1 flex-col')}>{threadBody}</div>;
}

function PreparingThread({
  activeThread,
  pendingMetadata,
}: {
  activeThread: NonNullable<ReturnType<typeof useThreadCore>>;
  pendingMetadata?: PreparationMessageMetadata;
}) {
  const message = preparationMessage(activeThread);
  const sandboxSteps = useSandboxSetupSteps(activeThread);
  const { retry, retrying } = useSandboxRetry(activeThread.id);
  return (
    <ThreadPreparationView
      prompt={message.content ?? activeThread.initialPrompt}
      projectId={activeThread.projectId}
      metadata={preparationMetadata(activeThread, message, pendingMetadata)}
      steps={sandboxSteps ?? activeThread.setupProgress ?? []}
      onRetry={sandboxSetupFailed(activeThread) ? retry : undefined}
      retrying={retrying}
      statusCard={
        !sandboxSteps && activeThread.mode === 'worktree' ? (
          <WorktreeCreatedCard threadId={activeThread.id} data={null} />
        ) : undefined
      }
    />
  );
}

type PreparationMessage = Partial<NonNullable<LoadedThread['lastUserMessage']>>;

function preparationMessage(activeThread: LoadedThread): PreparationMessage {
  return activeThread.lastUserMessage ?? {};
}

/** The persisted user message wins; thread defaults / pending metadata fill the gaps. */
function preparationMetadata(
  activeThread: LoadedThread,
  message: PreparationMessage,
  pendingMetadata?: PreparationMessageMetadata,
): PreparationMessageMetadata {
  return {
    model: message.model ?? activeThread.model,
    permissionMode: message.permissionMode ?? activeThread.permissionMode,
    effort: message.effort ?? pendingMetadata?.effort,
    timestamp: message.timestamp ?? activeThread.createdAt,
    images: message.images ?? pendingMetadata?.images,
  };
}

type LoadedThread = NonNullable<ReturnType<typeof useThreadCore>>;
function ThreadBody({
  activeThread,
  pendingMetadata,
}: {
  activeThread: LoadedThread;
  pendingMetadata?: PreparationMessageMetadata;
}) {
  const queuedCount = useQueuedCount(activeThread.id);
  const hasConversation = useThreadSelector(
    (thread) => thread?.messages.some((m) => m.role === 'assistant') ?? false,
  );
  // A sandbox that failed before its agent ever started keeps showing its
  // setup steps, so the failed step and its error stay visible.
  if (activeThread.status === 'setting_up' || sandboxSetupFailed(activeThread))
    return <PreparingThread activeThread={activeThread} pendingMetadata={pendingMetadata} />;
  // An idle thread that never ran opens on its starter. A fork is idle too,
  // but it carries the conversation it was forked from: show that instead.
  if (
    activeThread.status === 'idle' &&
    queuedCount === 0 &&
    activeThread.source !== 'fork' &&
    !hasConversation
  )
    return <ThreadIdleStarter activeThread={activeThread} />;
  return <ThreadChatView activeThread={activeThread} />;
}
