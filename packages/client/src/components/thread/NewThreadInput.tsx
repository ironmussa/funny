import type { Project } from '@funny/shared';
import { DEFAULT_PROVIDER } from '@funny/shared/models';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import type { TFunction } from 'i18next';
import {
  useState,
  useCallback,
  useMemo,
  useRef,
  useEffect,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { toast } from '@/components/ui/toast';
import { useProjects } from '@/data/projects/hooks';
import { useProjectThreadMode } from '@/data/runner/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useSaveBacklogOnLeave } from '@/hooks/use-save-backlog-on-leave';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { useThreadCreation, type OptimisticCreateHandlers } from '@/hooks/use-thread-creation';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { pickWithCreatedThread } from '@/lib/project-scope';
import { startWorkflowInvocation } from '@/lib/start-workflow-invocation';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { parseWorkflowInvocation, type WorkflowInvocation } from '@/lib/workflow-invocation';
import { buildThreadPath } from '@/navigation/thread-paths';
import { useProjectStore } from '@/stores/project-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadStore } from '@/stores/thread-store';
import { type NewThreadContext, useUIStore } from '@/stores/ui-store';

import { AvailableMcpServers } from '../AvailableMcpServers';
import { PromptInput } from '../PromptInput';
import {
  IssueContextBanner,
  NewThreadCreatingView,
  ScratchComposeView,
} from './NewThreadComposeViews';
import { NewThreadContextBar, NewThreadGreeting } from './NewThreadContextBar';
import { SaveBacklogDialog } from './SaveBacklogDialog';
import { type PreparationMessageMetadata } from './ThreadPreparationView';

/** Replicate server-side slugifyTitle for branch name preview. */
function slugifyTitle(title: string, maxLength = 40): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, maxLength)
      .replace(/-$/, '') || 'thread'
  );
}

interface NewThreadInputProps {
  /** Override the project ID (skips reading from global stores). */
  projectIdOverride?: string;
  /** Force scratch mode regardless of the global UI store flag. */
  isScratchOverride?: boolean;
  /** Called after a thread is successfully created. If provided, navigation is skipped. */
  onCreated?: (threadId: string) => void;
  /** Called when the user cancels (replaces the default global cancelNewThread). */
  onCancel?: () => void;
  /**
   * Grid cells (openspec `optimistic-thread-create`): the thread is shown under
   * its client-chosen id from the send onwards. Called with that id before the
   * request goes out; the caller places the thread at once.
   */
  onSeeded?: (threadId: string) => void;
  /** With `onSeeded`: the create failed; the thread is already discarded. */
  onCreateFailed?: (threadId: string, prompt: string) => void;
  /** Text the composer starts with (a failed create's prompt, given back). */
  initialPrompt?: string;
  /** With `initialPrompt`: start in worktree mode, whatever the project's default is. */
  initialWorktree?: boolean;
}

const log = createClientLogger('new-thread-input');

/**
 * Widens the project filter so a thread just created shows: its project is
 * added to the picked projects, and a scratch thread picks the quick chats
 * when only projects are picked. Every project picked (none) needs nothing.
 */
function useRevealCreatedThread() {
  const { projectIds, setProjectIds } = useProjectScope();
  return useCallback(
    (kind: 'scratch' | 'idle' | 'normal', projectId: string | null | undefined) => {
      if (kind === 'scratch') {
        const store = useSidebarProjectStore.getState();
        if (projectIds.length > 0 && !store.scratchPicked) {
          log.info('created_thread.reveal_scratch');
          store.setScratchPicked(true);
        }
        return;
      }
      if (!projectId) return;
      const next = pickWithCreatedThread(projectIds, projectId);
      if (!next) return;
      log.info('created_thread.reveal_project', { projectId });
      setProjectIds(next);
    },
    [projectIds, setProjectIds],
  );
}

/**
 * State plus a ref holding the same initial value. Callers write the ref next
 * to the state, for async callbacks that may close over a stale render.
 */
function useStateWithRef<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  return [value, setValue, ref] as const;
}

/**
 * Whether the user left this compose form (e.g. Alt+N remounts it) while a
 * create was still in flight. The thread is still created and listed, but
 * opening it would yank the user out of whatever they moved on to. Embedded
 * callers (`onCreated`) still want the id after closing the form, so they
 * never count as abandoned.
 */
function useComposeAttempt(onCreated: NewThreadInputProps['onCreated']) {
  const abandonedRef = useRef(false);
  useEffect(() => {
    abandonedRef.current = false;
    return () => {
      abandonedRef.current = true;
    };
  }, []);
  return useCallback(() => abandonedRef.current && !onCreated, [onCreated]);
}

/** After a create: whether the form was left meanwhile, and how to show the new thread. */
function useCreatedThreadFollowUp(onCreated: NewThreadInputProps['onCreated']) {
  return {
    isAbandoned: useComposeAttempt(onCreated),
    revealCreatedThread: useRevealCreatedThread(),
  };
}

/**
 * Mirrors the composer's worktree toggle for the branch preview: the user's
 * choice once they flip it, else the runtime row's default (which may still be
 * loading on the first render).
 */
function useWorktreePreview(defaultThreadMode: string): [boolean, (enabled: boolean) => void] {
  const [choice, setChoice] = useState<boolean | null>(null);
  return [choice ?? defaultThreadMode === 'worktree', setChoice];
}

export function NewThreadInput(props: NewThreadInputProps = {}) {
  const { projectIdOverride, isScratchOverride, onCreated, onCancel } = props;
  const navigate = useNavigate();
  const { t } = useTranslation();
  const {
    newThreadIsScratch,
    effectiveProjectId,
    project,
    defaultThreadMode,
    projectPath,
    defaultProvider,
  } = useComposeProject(projectIdOverride, isScratchOverride, props.initialWorktree);
  const newThreadIdleOnly = useUIStore((s) => s.newThreadIdleOnly);
  const addScratchThread = useThreadStore((s) => s.addScratchThread);
  const adoptCreatedThread = useThreadStore((s) => s.adoptCreatedThread);
  const activeDesignId = useUIStore((s) => s.activeDesignId);
  const issueContext = useUIStore((s) => s.newThreadIssueContext);
  const clearIssueContext = useUIStore((s) => s.clearIssueContext);
  const cancelNewThreadGlobal = useUIStore((s) => s.cancelNewThread);
  const cancelNewThread = onCancel ?? cancelNewThreadGlobal;
  const loadThreadsForProject = useThreadStore((s) => s.loadThreadsForProject);

  // ── Project path (for AvailableMcpServers) ──
  const [mcpProvider, setMcpProvider] = useMcpProvider(defaultProvider);

  // ── Worktree preview ──
  const [previewBranch, setPreviewBranch] = useState<string | null>(null);
  const [isWorktreeMode, setIsWorktreeMode] = useWorktreePreview(defaultThreadMode);

  // ── Save-to-backlog guard ──
  const { hasContentRef, latestPromptTextRef, handleContentChange } = useComposeContent(
    project?.name,
    setPreviewBranch,
  );
  const leave = useComposeLeaveGuard({
    effectiveProjectId,
    defaultThreadMode,
    latestPromptTextRef,
    hasContentRef,
    issueContext,
    initialRestoredPrompt: props.initialPrompt,
  });
  const { justSubmittedRef, restoredPrompt, setRestoredPrompt } = leave;
  // The refs are read by the async onSuccess callback, which may close over a
  // stale render.
  const [submittedPrompt, setSubmittedPrompt, submittedPromptRef] = useStateWithRef('');
  const [submittedMetadata, setSubmittedMetadata, submittedMetadataRef] = useStateWithRef<
    PreparationMessageMetadata | undefined
  >(undefined);
  // Pin the "Preparing…" loader from a successful submit until this component
  // unmounts via the navigation onSuccess triggers. The hook flips its local
  // `creating` flag back to false as soon as onSuccess resolves, but react-
  // router's URL commit (which is what unmounts this compose form) lands a
  // render later than that flip + the synchronous `cancelNewThread()` store
  // update. Without this pin there is a one-commit window where ThreadView
  // still renders the compose form with `creating === false`, flashing the
  // empty new-thread screen between "Preparing…" and the thread view.
  const [submitted, setSubmitted] = useState(false);
  const [workflowSubmitting, setWorkflowSubmitting] = useState(false);
  const [requestPending, setRequestPending] = useState(false);
  const { isAbandoned, revealCreatedThread } = useCreatedThreadFollowUp(onCreated);

  const handleThreadCreated = useCallback(
    async (threadId: string, kind: 'scratch' | 'idle' | 'normal', thread: any) => {
      // justSubmittedRef tells the unsaved-prompt guard to let the navigate
      // through. Only scratch + normal navigate; idle stays in place.
      if (kind === 'scratch' || kind === 'normal') {
        justSubmittedRef.current = true;
      }

      if (kind === 'scratch') {
        addScratchThread(thread);
      } else {
        // The row first: the thread is selected below, before the list
        // refresh lands, and the right pane must not see a thread with no
        // project in between (it reset and blinked).
        if (kind === 'normal' && thread?.id) adoptCreatedThread(thread);
        // Idle + normal both refresh the project's thread list.
        await refreshCreatedProject(effectiveProjectId, kind, loadThreadsForProject);
      }
      if (isAbandoned()) return;
      revealCreatedThread(kind, effectiveProjectId);

      if (kind === 'idle') {
        toast.success(t('toast.sentToBacklog', { title: threadDisplayTitle(thread?.title) }));
        if (onCreated) {
          onCreated(threadId);
        } else {
          cancelNewThread();
        }
        return;
      }

      finishCreatedThread(
        threadId,
        onCreated,
        cancelNewThread,
        navigate,
        createdThreadPath(kind, threadId, effectiveProjectId, activeDesignId),
        {
          pendingPrompt: submittedPromptRef.current,
          pendingMetadata: submittedMetadataRef.current,
        },
      );
    },
    [
      activeDesignId,
      addScratchThread,
      adoptCreatedThread,
      cancelNewThread,
      effectiveProjectId,
      isAbandoned,
      justSubmittedRef,
      loadThreadsForProject,
      navigate,
      onCreated,
      revealCreatedThread,
      t,
      submittedPromptRef,
      submittedMetadataRef,
    ],
  );

  const { creating, createThread: createThreadFromHook } = useThreadCreation({
    projectId: newThreadIsScratch ? null : (effectiveProjectId ?? null),
    defaultThreadMode,
    isScratch: newThreadIsScratch,
    forceIdle: newThreadIdleOnly,
    designId: activeDesignId ?? undefined,
    onSuccess: handleThreadCreated,
    optimistic: useOptimisticHandlers(props.onSeeded, props.onCreateFailed, submittedPromptRef),
  });

  const handleCreate = useCallback(
    async (
      prompt: string,
      opts: Parameters<typeof createThreadFromHook>[1],
      images?: any[],
    ): Promise<boolean> => {
      // SAFETY: PromptInput fills model, mode and effort from its model, permission
      // and effort selectors, which only offer AgentModel, PermissionMode and
      // EffortLevel values; SubmitOpts types them as plain strings.
      const metadata: PreparationMessageMetadata = {
        model: opts.model as PreparationMessageMetadata['model'],
        permissionMode: opts.mode as PreparationMessageMetadata['permissionMode'],
        effort: opts.effort as PreparationMessageMetadata['effort'],
        timestamp: new Date().toISOString(),
        images,
      };
      setSubmittedMetadata(metadata);
      submittedMetadataRef.current = metadata;
      const workflowParse = parseWorkflowInvocation(prompt);
      if (!workflowParse.ok) {
        toast.error(workflowParse.error);
        return false;
      }
      const { invocation } = workflowParse;
      if (invocation) {
        if (newThreadIsScratch || !effectiveProjectId) {
          toast.error('Workflows require a project thread.');
          return false;
        }

        setRestoredPrompt(null);
        setSubmittedPrompt(prompt);
        submittedPromptRef.current = prompt;
        return whilePending(setWorkflowSubmitting, () =>
          createWorkflowThread({
            invocation,
            opts,
            images,
            projectId: effectiveProjectId,
            defaultThreadMode,
            designId: activeDesignId,
            t,
            onThreadCreated: handleThreadCreated,
          }),
        );
      }

      // Reset restored-prompt before the call so the field clears if it succeeds.
      setRestoredPrompt(null);
      setSubmittedPrompt(prompt);
      submittedPromptRef.current = prompt;
      setRequestPending(true);
      const ok = await createThreadFromHook(prompt, opts, images).finally(() => {
        setRequestPending(false);
      });
      // A failed submit: the mounted composer gives back its own content
      // (text, chips, attachments), so nothing is restored here.
      if (!ok) return ok;
      // Only pin the loader when onSuccess will navigate away (and thus unmount
      // this component). Idle threads and design-view creates stay on this
      // screen, so pinning there would strand the loader forever. Mirrors the
      // navigation conditions in onSuccess above.
      // "Send to backlog" creates an idle thread just like idle-only mode:
      // it stays on this screen (toast only), so it must not pin the loader.
      const willNavigateAway = shouldNavigateAfterCreate(
        !!onCreated,
        newThreadIdleOnly,
        opts.sendToBacklog === true,
        newThreadIsScratch,
        !!activeDesignId,
      );
      if (willNavigateAway) setSubmitted(true);
      return ok;
    },
    [
      activeDesignId,
      createThreadFromHook,
      defaultThreadMode,
      effectiveProjectId,
      handleThreadCreated,
      newThreadIdleOnly,
      newThreadIsScratch,
      onCreated,
      t,
      setSubmittedPrompt,
      setSubmittedMetadata,
      setRestoredPrompt,
      submittedPromptRef,
      submittedMetadataRef,
    ],
  );

  // Context bar content (branch picker, plus the new worktree's
  // branch name in worktree mode) — rendered by the prompt input at the top,
  // next to the worktree switch. Shared with the kanban "Add thread" dialog
  // (SlideUpPrompt) via NewThreadContextBar.
  const contextBar = (
    <NewThreadContextBar
      projectId={effectiveProjectId || undefined}
      worktreeBranch={isWorktreeMode ? previewBranch : null}
    />
  );

  // The composer stays mounted (hidden) while the create is in flight, so a
  // failed create gives back the prompt, attachments and picks (provider,
  // model, mode, effort, runtime) as the user left them. Unmounting it reset
  // the picks to the project's defaults.
  const pending = creating || requestPending || submitted || workflowSubmitting;

  return (
    <>
      {pending && (
        <NewThreadCreatingView
          prompt={submittedPrompt}
          metadata={submittedMetadata}
          projectId={effectiveProjectId || undefined}
        />
      )}
      <div className={cn('contents', pending && 'hidden')}>
        {newThreadIsScratch ? (
          // The handleCreate() branch above routes to api.createScratchThread().
          <ScratchComposeView
            onSubmit={handleCreate}
            loading={creating}
            onContentChange={handleContentChange}
            initialPrompt={restoredPrompt ?? undefined}
          />
        ) : (
          <ProjectComposeView
            projectId={effectiveProjectId || undefined}
            projectPath={projectPath || undefined}
            defaultThreadMode={defaultThreadMode}
            issueContext={issueContext}
            onDismissIssue={clearIssueContext}
            leave={leave}
            onSubmit={handleCreate}
            loading={creating}
            contextBar={contextBar}
            onContentChange={handleContentChange}
            onWorktreeModeChange={setIsWorktreeMode}
            mcpProvider={mcpProvider}
            onProviderChange={setMcpProvider}
          />
        )}
      </div>
    </>
  );
}

/** The project composer: greeting, issue context, prompt, MCP servers, leave guard. */
function ProjectComposeView({
  projectId,
  projectPath,
  defaultThreadMode,
  issueContext,
  onDismissIssue,
  leave,
  onSubmit,
  loading,
  contextBar,
  onContentChange,
  onWorktreeModeChange,
  mcpProvider,
  onProviderChange,
}: {
  projectId: string | undefined;
  projectPath: string | undefined;
  defaultThreadMode: 'local' | 'worktree';
  issueContext: NewThreadContext | null;
  onDismissIssue: () => void;
  leave: ReturnType<typeof useComposeLeaveGuard>;
  onSubmit: ComponentProps<typeof PromptInput>['onSubmit'];
  loading: boolean;
  contextBar: ReactNode;
  onContentChange: ComponentProps<typeof PromptInput>['onContentChange'];
  onWorktreeModeChange: (enabled: boolean) => void;
  mcpProvider: ComponentProps<typeof AvailableMcpServers>['provider'];
  onProviderChange: ComponentProps<typeof PromptInput>['onProviderChange'];
}) {
  return (
    <div className="text-muted-foreground flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-3xl min-w-0">
        <NewThreadGreeting projectId={projectId} />
        {issueContext && <IssueContextBanner context={issueContext} onDismiss={onDismissIssue} />}
        <PromptInput
          key={leave.promptKey}
          onSubmit={onSubmit}
          loading={loading}
          isNewThread
          showBacklog
          newThreadContextBar={contextBar}
          projectId={projectId}
          defaultThreadMode={defaultThreadMode}
          initialPrompt={leave.initialPrompt}
          onContentChange={onContentChange}
          onWorktreeModeChange={onWorktreeModeChange}
          onProviderChange={onProviderChange}
        />
        <AvailableMcpServers
          projectPath={projectPath}
          projectId={projectId}
          provider={mcpProvider}
        />
      </div>
      <SaveBacklogDialog
        open={leave.blocker.state === 'blocked'}
        loading={leave.savingBacklog}
        onSave={leave.handleSaveToBacklog}
        onDiscard={leave.handleDiscard}
        onCancel={leave.handleCancel}
      />
    </div>
  );
}

async function refreshCreatedProject(
  projectId: string | null | undefined,
  kind: 'idle' | 'normal',
  load: (projectId: string) => Promise<void>,
) {
  if (!projectId) return;
  const refresh = load(projectId);
  if (kind === 'idle') await refresh;
  else
    void refresh.catch(() => {
      /* Sidebar refresh must not block opening the new thread. */
    });
}

function composePromptKey(
  projectId: string | null | undefined,
  fromIssue: boolean,
  prefill: string | null | undefined,
  draftGeneration: number,
) {
  if (fromIssue) return `${projectId}-issue-${draftGeneration}`;
  return prefill
    ? `${projectId}-prefill-${prefill.length}-${draftGeneration}`
    : `${projectId}-${draftGeneration}`;
}

/**
 * The unsaved-prompt guard (save to backlog / discard when leaving) plus the
 * composer reset once the prompt left: this form stays mounted under overlays
 * such as Settings, so the bumped generation remounts PromptInput empty;
 * otherwise the old text, and the guard, would come back on the next navigation.
 */
function useComposeLeaveGuard({
  effectiveProjectId,
  defaultThreadMode,
  latestPromptTextRef,
  hasContentRef,
  issueContext,
  initialRestoredPrompt,
}: {
  effectiveProjectId: string | null | undefined;
  defaultThreadMode: 'local' | 'worktree';
  latestPromptTextRef: RefObject<string>;
  hasContentRef: RefObject<boolean>;
  issueContext: { prompt?: string } | null | undefined;
  initialRestoredPrompt?: string;
}) {
  const clearIssueContext = useUIStore((s) => s.clearIssueContext);
  const initialPrefill = useComposePrefill();
  // Skip blocking when the user just submitted (created a thread successfully)
  const justSubmittedRef = useRef(false);
  const [restoredPrompt, setRestoredPrompt] = useState<string | null>(
    initialRestoredPrompt ?? null,
  );
  const [draftGeneration, setDraftGeneration] = useState(0);
  const handleDraftLeft = useCallback(() => {
    setRestoredPrompt(null);
    clearIssueContext();
    setDraftGeneration((n) => n + 1);
  }, [clearIssueContext]);
  const guard = useSaveBacklogOnLeave({
    effectiveProjectId: effectiveProjectId ?? undefined,
    defaultThreadMode,
    latestPromptTextRef,
    hasContentRef,
    justSubmittedRef,
    onDraftLeft: handleDraftLeft,
  });
  // A prefill is offered once: after a discard the composer starts empty.
  const prefill = draftGeneration === 0 ? initialPrefill : null;
  return {
    ...guard,
    justSubmittedRef,
    restoredPrompt,
    setRestoredPrompt,
    promptKey: composePromptKey(effectiveProjectId, !!issueContext, prefill, draftGeneration),
    initialPrompt: issueContext?.prompt ?? prefill ?? restoredPrompt ?? undefined,
  };
}
/** The hook's optimistic handlers, when the caller shows the thread before the server answers. */
function useOptimisticHandlers(
  onSeeded: NewThreadInputProps['onSeeded'],
  onCreateFailed: NewThreadInputProps['onCreateFailed'],
  submittedPromptRef: RefObject<string>,
): OptimisticCreateHandlers | undefined {
  return useMemo(
    () =>
      onSeeded
        ? {
            onSeeded,
            onFailed: (threadId: string) => onCreateFailed?.(threadId, submittedPromptRef.current),
          }
        : undefined,
    [onSeeded, onCreateFailed, submittedPromptRef],
  );
}

function shouldNavigateAfterCreate(
  hasCallback: boolean,
  idleOnly: boolean,
  sendToBacklog: boolean,
  scratch: boolean,
  hasDesign: boolean,
) {
  return !hasCallback && !idleOnly && !sendToBacklog && (scratch || !hasDesign);
}

/** Where a created scratch or normal thread opens (the grid); `undefined` stays in place. */
function createdThreadPath(
  kind: 'scratch' | 'normal',
  threadId: string,
  projectId: string | null | undefined,
  designId: string | null | undefined,
) {
  if (kind === 'scratch') return buildThreadPath({ id: threadId });
  return !designId && projectId ? buildThreadPath({ id: threadId }) : undefined;
}

function finishCreatedThread(
  threadId: string,
  onCreated: ((id: string) => void) | undefined,
  cancel: () => void,
  navigate: ReturnType<typeof useNavigate>,
  path: string | undefined,
  state: { pendingPrompt: string; pendingMetadata?: PreparationMessageMetadata },
) {
  if (onCreated) {
    onCreated(threadId);
    return;
  }
  useThreadStore.setState({ selectedThreadId: threadId });
  cancel();
  if (path) navigate(path, { state });
}

function useComposeProject(
  projectIdOverride: string | undefined,
  isScratchOverride: boolean | undefined,
  initialWorktree: boolean | undefined,
) {
  const newThreadProjectId = useUIStore((s) => s.newThreadProjectId);
  const newThreadIsScratchStore = useUIStore((s) => s.newThreadIsScratch);
  const newThreadIsScratch = isScratchOverride ?? newThreadIsScratchStore;
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const effectiveProjectId = projectIdOverride || newThreadProjectId || selectedProjectId;
  const projects = useProjects();
  const project = effectiveProjectId
    ? projects.find((p) => p.id === effectiveProjectId)
    : undefined;
  // Local/worktree comes from the caller's runtime row (project-runtime-settings).
  const projectThreadMode = useProjectThreadMode(effectiveProjectId);
  // Kept from the mount: a grid cell forgets its preset once the composer took it.
  const [startsInWorktree] = useState(initialWorktree ?? false);
  const contextWantsWorktree = useUIStore((s) => s.newThreadIssueContext?.worktree ?? false);
  const defaultThreadMode =
    startsInWorktree || contextWantsWorktree ? 'worktree' : projectThreadMode;
  return {
    newThreadIsScratch,
    effectiveProjectId,
    project,
    ...composeProjectDefaults(project),
    defaultThreadMode,
  };
}

function composeProjectDefaults(project: Project | undefined) {
  // The thread mode comes from the caller's runtime row (project-runtime-settings),
  // resolved by the hook above; it is not a project-level default.
  return {
    projectPath: project?.path ?? '',
    defaultProvider: project?.defaultProvider ?? DEFAULT_PROVIDER,
  };
}

/**
 * Tracks the prompt's content for the unsaved-prompt guard and updates the
 * worktree preview branch name (mirrors server-side naming).
 */
function useComposeContent(
  projectName: string | undefined,
  setPreviewBranch: (branch: string | null) => void,
) {
  const hasContentRef = useRef(false);
  const latestPromptTextRef = useRef('');
  const handleContentChange = useCallback(
    (hasContent: boolean, text: string) => {
      hasContentRef.current = hasContent;
      latestPromptTextRef.current = text;
      // Update worktree preview branch name (mirrors server-side naming)
      if (hasContent && text.trim()) {
        const projectSlug = slugifyTitle(projectName || 'project');
        const titleSlug = slugifyTitle(text.slice(0, 200));
        setPreviewBranch(`${projectSlug}/${titleSlug}-xxxxxx`);
      } else {
        setPreviewBranch(null);
      }
    },
    [projectName, setPreviewBranch],
  );
  return { hasContentRef, latestPromptTextRef, handleContentChange };
}

/**
 * One-shot: capture the prefill at mount time, then clear it from the store
 * so it doesn't bleed into the next compose. The captured value is what
 * gets passed to PromptInput as initialPrompt.
 */
function useComposePrefill() {
  const composePrefillPrompt = useUIStore((s) => s.composePrefillPrompt);
  const setComposePrefillPrompt = useUIStore((s) => s.setComposePrefillPrompt);
  // Captured once: the store entry is cleared right after mount.
  const [initialPrefill] = useState(composePrefillPrompt);
  const clearComposePrefill = useStableCallback(() => {
    if (composePrefillPrompt !== null) setComposePrefillPrompt(null);
  });
  // Run once at mount; do NOT re-run when the store value flips back to null.
  useEffect(() => {
    clearComposePrefill();
  }, [clearComposePrefill]);
  return initialPrefill;
}

/** The provider whose MCP servers are listed; follows the project default when it changes. */
function useMcpProvider(defaultProvider: string) {
  const [mcpProvider, setMcpProvider] = useState(defaultProvider);

  // Follow the default provider when it changes, without an extra effect pass.
  const [seenDefaultProvider, setSeenDefaultProvider] = useState(defaultProvider);
  if (seenDefaultProvider !== defaultProvider) {
    setSeenDefaultProvider(defaultProvider);
    setMcpProvider(defaultProvider);
  }
  return [mcpProvider, setMcpProvider] as const;
}

type CreateThreadOpts = Parameters<ReturnType<typeof useThreadCreation>['createThread']>[1];

/** Creates an idle thread for a workflow invocation and starts the workflow on it. */
async function createWorkflowThread({
  invocation,
  opts,
  images,
  projectId,
  defaultThreadMode,
  designId,
  t,
  onThreadCreated,
}: {
  invocation: WorkflowInvocation;
  opts: CreateThreadOpts;
  images: any[] | undefined;
  projectId: string;
  defaultThreadMode: 'local' | 'worktree';
  designId: string | null | undefined;
  t: TFunction;
  onThreadCreated: (threadId: string, kind: 'normal', thread: any) => Promise<void>;
}): Promise<boolean> {
  const workflowPrompt = invocation.prompt ?? `Run workflow ${invocation.workflowName}`;
  const createResult = await api.createIdleThread({
    projectId,
    title: workflowPrompt.slice(0, 200),
    // SAFETY: PromptInput's buildThreadOptions sets threadMode from a
    // 'local' | 'worktree' value; SubmitOpts types it as a plain string.
    mode: (opts.threadMode as 'local' | 'worktree') || defaultThreadMode,
    baseBranch: opts.baseBranch,
    prompt: workflowPrompt,
    images,
    designId: designId || undefined,
  });

  // On failure the composer gives back its own content (it stays mounted).
  if (createResult.isErr()) {
    toast.error(createResult.error.message);
    return false;
  }

  // Not awaited: the thread opens at once, while its worktree may still be made.
  void startWorkflowInvocation(
    { id: createResult.value.id, projectId },
    invocation,
    { fileReferences: opts.fileReferences, symbolReferences: opts.symbolReferences },
    t,
  );

  await onThreadCreated(createResult.value.id, 'normal', createResult.value);
  return true;
}
