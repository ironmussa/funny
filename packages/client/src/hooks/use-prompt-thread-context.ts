import type { AgentProvider, Project } from '@funny/shared';
import {
  DEFAULT_MODEL,
  DEFAULT_PERMISSION_MODE,
  DEFAULT_PROVIDER,
  getModelContextWindow,
  type AgentModel,
} from '@funny/shared/models';
import { useMemo } from 'react';

import { useContextUsage } from '@/data/context-usage/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useProjectThreadMode } from '@/data/runner/hooks';
import type { ContextUsage } from '@/lib/context-usage-types';
import { normalizeEffort } from '@/lib/providers';
import { resolveThreadBranch } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useThreadSelector } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

import type { ThreadOverride } from './prompt-input-types';

// Stable empty default so threads without an init payload don't churn the editor.
const EMPTY_SLASH_COMMANDS: string[] = [];
const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Model defaults inherited from the project (falling back to global defaults). */
function resolveModelDefaults(project: Project | undefined) {
  const defaultProvider = project?.defaultProvider ?? DEFAULT_PROVIDER;
  const defaultModel = project?.defaultModel ?? DEFAULT_MODEL;
  return {
    defaultProvider,
    defaultModel,
    defaultEffort: normalizeEffort(defaultModel, defaultProvider, project?.defaultEffort),
  };
}

/**
 * Permission-mode default inherited from the project. The thread mode is NOT
 * here: it comes from the caller's runtime row (change project-runtime-settings),
 * resolved in the hook below.
 */
function resolveModeDefaults(project: Project | undefined) {
  return {
    defaultPermissionMode: project?.defaultPermissionMode ?? DEFAULT_PERMISSION_MODE,
  };
}

/**
 * Whether a usage snapshot was reported by the thread's current provider and
 * model. A snapshot with no provider (older runtimes, persisted rows) matches.
 */
function usageMatchesRun(
  usage: ContextUsage | undefined,
  provider: AgentProvider | null | undefined,
  model: AgentModel | null | undefined,
): boolean {
  if (!usage) return false;
  if (usage.provider && provider && usage.provider !== provider) return false;
  if (usage.model && model && usage.model !== model) return false;
  return true;
}

/**
 * Context-window usage percentage for the ring. Hidden until the agent has
 * actually reported usage: new and forked threads start at 0 and the displayed
 * % would be misleading (a fork inherits real context but no usage event has
 * fired yet for the new threadId). Codex SDK only reports aggregate usage for
 * a whole turn (which can span many model requests), not a snapshot of the
 * active context window, so never render it as a context percentage.
 */
function computeContextUsage(
  provider: AgentProvider | null | undefined,
  model: AgentModel | null | undefined,
  tokens: number,
  usage: ContextUsage | undefined,
) {
  const reportedMax = usageMatchesRun(usage, provider, model) ? usage?.maxTokens : undefined;
  const contextMaxTokens =
    reportedMax ??
    (provider && model ? getModelContextWindow(provider, model) : DEFAULT_CONTEXT_WINDOW);
  const contextPct =
    provider !== 'codex' && tokens > 0
      ? Math.min(100, (tokens / contextMaxTokens) * 100)
      : undefined;
  return { contextMaxTokens, contextPct };
}

/**
 * Resolves the project the composer works against. For an existing thread
 * this is the thread's OWN project — not the globally-selected one. This
 * matters in the live-columns grid, where each column renders its own
 * PromptInput for a different thread (and possibly a different project) while
 * the global selection points elsewhere. New threads resolve from the
 * selected/prop project.
 */
export function usePromptProjectContext({
  isNewThread,
  propProjectId,
  defaultThreadMode,
  threadOverride,
}: {
  isNewThread: boolean;
  propProjectId?: string;
  /** Mode a new thread starts in, when it is not the project's default. */
  defaultThreadMode?: 'local' | 'worktree';
  threadOverride?: ThreadOverride;
}) {
  const projects = useProjects();
  const storeSelectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const storeThreadProjectId = useThreadSelector((t) => t?.projectId);
  const threadProjectId = threadOverride?.projectId ?? storeThreadProjectId;
  const resolvedProjectId =
    (!isNewThread && threadProjectId) || propProjectId || storeSelectedProjectId;
  const effectiveProject = resolvedProjectId
    ? projects.find((p) => p.id === resolvedProjectId)
    : undefined;
  // A new-thread composer can still be rendered beneath the previously active
  // thread's context. Never let that stale thread override the project chosen
  // for the new thread; existing-thread composers still follow their owner.
  const selectedProjectId = isNewThread
    ? resolvedProjectId
    : (threadProjectId ?? storeSelectedProjectId);
  const projectPath = useMemo(
    () => (resolvedProjectId ? (projects.find((p) => p.id === resolvedProjectId)?.path ?? '') : ''),
    [resolvedProjectId, projects],
  );
  // The local/worktree default now comes from the caller's own runtime row
  // (change project-runtime-settings), not the project-wide default_mode.
  const projectThreadMode = useProjectThreadMode(resolvedProjectId);

  return {
    projects,
    resolvedProjectId,
    selectedProjectId,
    effectiveProject,
    projectPath,
    ...resolveModelDefaults(effectiveProject),
    ...resolveModeDefaults(effectiveProject),
    defaultThreadMode: defaultThreadMode ?? projectThreadMode,
  };
}

/** User-message history (oldest → newest) for ↑/↓ prompt recall. */
function usePromptMessageHistory(threadId: string | null | undefined) {
  const threadMessages = useThreadStore((s) =>
    threadId ? s.threadDataById[threadId]?.messages : undefined,
  );
  const lastUserMessage = useThreadStore((s) =>
    threadId ? s.threadDataById[threadId]?.lastUserMessage : undefined,
  );
  // The loaded conversation window is normally enough here. `lastUserMessage`
  // is included separately for paginated threads, so add it when it falls
  // outside that window and keep history navigation useful for long threads.
  return useMemo(() => {
    const messages = threadMessages?.filter((message) => message.role === 'user') ?? [];
    if (lastUserMessage && !messages.some((message) => message.id === lastUserMessage.id)) {
      messages.push(lastUserMessage);
    }
    return messages.map((message) => message.content);
  }, [threadMessages, lastUserMessage]);
}

/** Active thread identity fields (resolved via context, overridable per column). */
function useActiveThreadIdentity(o: ThreadOverride) {
  const storePermissionMode = useThreadSelector((t) => t?.permissionMode);
  const storeWorktreePath = useThreadSelector((t) => t?.worktreePath);
  const storeProvider = useThreadSelector((t) => t?.provider);
  const storeModel = useThreadSelector((t) => t?.model);
  return {
    activeThreadPermissionMode: o.permissionMode ?? storePermissionMode,
    activeThreadWorktreePath: o.worktreePath ?? storeWorktreePath,
    activeThreadProvider: o.provider ?? storeProvider,
    activeThreadModel: o.model ?? storeModel,
  };
}

/** Active thread branch fields (resolved via context, overridable per column). */
function useActiveThreadBranches(o: ThreadOverride) {
  const storeBranch = useThreadSelector((t) => (t ? resolveThreadBranch(t) : undefined));
  const storeBaseBranch = useThreadSelector((t) => t?.baseBranch);
  return {
    activeThreadBranch: o.branch ?? storeBranch,
    activeThreadBaseBranch: o.baseBranch ?? storeBaseBranch,
  };
}

const EMPTY_OVERRIDE: ThreadOverride = {};

/** Everything the composer reads from the thread it is attached to. */
export function usePromptActiveThread(
  threadId: string | undefined,
  threadOverride: ThreadOverride | undefined,
) {
  const o = threadOverride ?? EMPTY_OVERRIDE;
  const identity = useActiveThreadIdentity(o);
  const branches = useActiveThreadBranches(o);
  // The full active thread (submit, the context ring, the factory run in the footer).
  const activeThread = useThreadSelector((t) => t);
  // SDK-reported slash commands for this thread — merged into the editor's
  // slash autocomplete alongside skills.
  const sdkSlashCommands =
    useThreadSelector((t) => t?.initInfo?.slashCommands) ?? EMPTY_SLASH_COMMANDS;
  const contextUsage = useContextUsage(threadId);
  const activeThreadContextTokens =
    o.contextUsage?.cumulativeInputTokens ?? contextUsage?.cumulativeInputTokens ?? 0;
  // The breakdown describes the run that reported it: hide it once the thread
  // moved to another provider or model.
  const activeThreadContextBreakdown = usageMatchesRun(
    contextUsage,
    identity.activeThreadProvider,
    identity.activeThreadModel,
  )
    ? contextUsage?.breakdown
    : undefined;
  const activeThreadLastEffort = useThreadSelector((t) => t?.lastUserMessage?.effort);
  const activeThreadRuntime = useThreadSelector((t) => t?.runtime);
  const updateThreadPermissionMode = useThreadStore((s) => s.updateThreadPermissionMode);
  const messageHistory = usePromptMessageHistory(threadId);

  return {
    ...identity,
    ...branches,
    activeThread,
    sdkSlashCommands,
    activeThreadContextTokens,
    activeThreadContextBreakdown,
    activeThreadLastEffort,
    activeThreadRuntime,
    updateThreadPermissionMode,
    messageHistory,
    ...computeContextUsage(
      identity.activeThreadProvider,
      identity.activeThreadModel,
      activeThreadContextTokens,
      contextUsage,
    ),
  };
}
