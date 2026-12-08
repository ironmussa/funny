/**
 * ThreadContext — tells each subtree "which thread to read from".
 *
 * Resolves the loaded payload from the unified `threadDataById` map and
 * puts the thread's collection row on top (`thread-view.ts`), so row fields
 * (status, title, …) are always the canonical ones. Both the right pane and
 * the live-columns grid use the same provider with the same resolution path —
 * the only difference is which `threadId` the provider carries.
 *
 * Hooks throw when used without a provider.
 */

import type { Thread } from '@funny/shared';
import { createContext, useContext, useMemo, type Context, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useProjects } from '@/data/projects/hooks';
import { useThreadById } from '@/data/threads/hooks';

import type { ThreadWithMessages } from './thread-store';
import { useThreadStore } from './thread-store';
import { mergeThreadView, readThreadView } from './thread-view';

interface ThreadContextValue {
  threadId: string | null;
}

// Keep the context object stable across Vite hot replacements. Otherwise an
// already-mounted provider can hold the previous module's context while newly
// evaluated hooks read from a fresh one and incorrectly report no ancestor.
// SAFETY: the only writer of `hot.data.threadContext` is the block below, which stores the
// ThreadContext this module created.
const ThreadContext =
  (import.meta.hot?.data?.threadContext as Context<ThreadContextValue | null> | undefined) ??
  createContext<ThreadContextValue | null>(null);

// The thread's live row, read once by the provider. Every `useThread*` hook
// used to run its own live query for it, and a thread view has hundreds of
// consumers (three queries per tool card): opening a thread of 200 to 300 rows
// spent about 100 ms building those queries. It is a context of its own, so a
// row change does not re-render the hooks that read only the thread's id.
// SAFETY: the only writer of `hot.data.threadRowContext` is the block below.
const ThreadRowContext =
  (import.meta.hot?.data?.threadRowContext as Context<Thread | undefined> | undefined) ??
  createContext<Thread | undefined>(undefined);

// The directory the thread works in, resolved once by the provider for the
// same reason: every tool card reads it to shorten the paths it shows.
// SAFETY: the only writer of `hot.data.threadWorkspacePathContext` is the block below.
const ThreadWorkspacePathContext =
  (import.meta.hot?.data?.threadWorkspacePathContext as Context<string | undefined> | undefined) ??
  createContext<string | undefined>(undefined);

if (import.meta.hot?.data) {
  import.meta.hot.data.threadContext = ThreadContext;
  import.meta.hot.data.threadRowContext = ThreadRowContext;
  import.meta.hot.data.threadWorkspacePathContext = ThreadWorkspacePathContext;
}

interface ThreadProviderProps {
  threadId: string | null;
  children: ReactNode;
}

export function ThreadProvider({ threadId, children }: ThreadProviderProps) {
  const value = useMemo<ThreadContextValue>(() => ({ threadId }), [threadId]);
  const row = useThreadById(threadId);
  const projects = useProjects();
  const projectId = useThreadStore((s) => resolveThread(s, value, row)?.projectId);
  const worktreePath = useThreadStore((s) => resolveThread(s, value, row)?.worktreePath);
  const workspacePath = useMemo(
    () => worktreePath || projects.find((p) => p.id === projectId)?.path,
    [projects, projectId, worktreePath],
  );
  return (
    <ThreadContext.Provider value={value}>
      <ThreadRowContext.Provider value={row}>
        <ThreadWorkspacePathContext.Provider value={workspacePath}>
          {children}
        </ThreadWorkspacePathContext.Provider>
      </ThreadRowContext.Provider>
    </ThreadContext.Provider>
  );
}

function useThreadContext(): ThreadContextValue {
  const ctx = useContext(ThreadContext);
  if (!ctx) {
    throw new Error('useThread* hooks require a <ThreadProvider> ancestor');
  }
  return ctx;
}

/** Resolves the thread view (payload + row) inside a Zustand selector. */
function resolveThread(
  state: { threadDataById: Record<string, ThreadWithMessages> },
  ctx: ThreadContextValue,
  row: Thread | undefined,
): ThreadWithMessages | null {
  if (!ctx.threadId) return null;
  return mergeThreadView(state.threadDataById[ctx.threadId], row);
}

/** A thread context and its live row. */
interface ThreadSource {
  ctx: ThreadContextValue;
  row: Thread | undefined;
}

/** Context plus the live row, so row changes re-render consumers. */
function useThreadSource(): ThreadSource {
  return { ctx: useThreadContext(), row: useContext(ThreadRowContext) };
}

// ── Public hooks ─────────────────────────────────────────────────────

export function useThreadId(): string | undefined {
  return useThreadContext().threadId ?? undefined;
}

/** The thread id, or undefined outside a `<ThreadProvider>` (cards rendered on their own). */
export function useOptionalThreadId(): string | undefined {
  return useContext(ThreadContext)?.threadId ?? undefined;
}

/**
 * Generic selector — for one-off reads not covered by the named hooks.
 * Re-runs on every store change, row change AND context change.
 */
export function useThreadSelector<T>(selector: (thread: ThreadWithMessages | null) => T): T {
  const { ctx, row } = useThreadSource();
  return useThreadStore((s) => selector(resolveThread(s, ctx, row)));
}

export function useThreadStatus() {
  const { ctx, row } = useThreadSource();
  return useThreadStore((s) => resolveThread(s, ctx, row)?.status);
}

export function useThreadProjectId() {
  const { ctx, row } = useThreadSource();
  return useThreadStore((s) => resolveThread(s, ctx, row)?.projectId);
}

/**
 * The project of the enclosing thread, or undefined outside a `<ThreadProvider>`
 * (a message card rendered on its own) and for a scratch thread.
 */
export function useOptionalThreadProjectId(): string | undefined {
  return useContext(ThreadRowContext)?.projectId || undefined;
}

export function useThreadWorktreePath() {
  const { ctx, row } = useThreadSource();
  return useThreadStore((s) => resolveThread(s, ctx, row)?.worktreePath);
}

/**
 * The directory the thread works in: its worktree, or its project's path.
 * Undefined for a scratch thread and while the project is not loaded.
 */
export function useThreadWorkspacePath(): string | undefined {
  useThreadContext();
  return useContext(ThreadWorkspacePathContext);
}

export function useThreadBranch() {
  const { ctx, row } = useThreadSource();
  return useThreadStore((s) => resolveThread(s, ctx, row)?.branch);
}

export function useThreadMessages() {
  const ctx = useThreadContext();
  return useThreadStore((s) =>
    ctx.threadId ? s.threadDataById[ctx.threadId]?.messages : undefined,
  );
}

export function useThreadEvents() {
  const ctx = useThreadContext();
  return useThreadStore((s) =>
    ctx.threadId ? s.threadDataById[ctx.threadId]?.threadEvents : undefined,
  );
}

export function useCompactionEvents() {
  const ctx = useThreadContext();
  return useThreadStore((s) =>
    ctx.threadId ? s.threadDataById[ctx.threadId]?.compactionEvents : undefined,
  );
}

/** Thread minus the high-churn arrays, so updates to messages/events don't re-render core consumers. */
export type ThreadCore = Omit<ThreadWithMessages, 'messages' | 'threadEvents' | 'compactionEvents'>;

export function useThreadCore(): ThreadCore | null {
  const { ctx, row } = useThreadSource();
  return useThreadStore(
    useShallow((s) => {
      const t = resolveThread(s, ctx, row);
      if (!t) return null;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { messages, threadEvents, compactionEvents, ...core } = t;
      return core;
    }),
  );
}

// ── Hooks outside a ThreadProvider ───────────────────────────────────

/** The open thread (`activeThread`) with current row fields. */
export function useActiveThreadView(): ThreadWithMessages | null {
  const row = useThreadById(useThreadStore((s) => s.activeThread?.id));
  return useThreadStore((s) => mergeThreadView(s.activeThread, row));
}

/**
 * A thread by id: its loaded payload (right pane or live column) with current
 * row fields, or just its row when the payload is not loaded.
 */
export function useThreadViewById(
  threadId: string | null | undefined,
): ThreadWithMessages | Thread | null {
  const row = useThreadById(threadId);
  const view = useThreadStore((s) =>
    threadId ? mergeThreadView(s.threadDataById[threadId], row) : null,
  );
  return view ?? row ?? null;
}

/**
 * Select one value from the open thread's view. Unlike `useActiveThreadView`,
 * the component re-renders only when the selected value changes, not on every
 * streamed message. Return a primitive, or pass `useShallow(select)` for an
 * object.
 */
export function useActiveThreadSelect<T>(select: (thread: ThreadWithMessages | null) => T): T {
  const row = useThreadById(useThreadStore((s) => s.activeThread?.id));
  return useThreadStore((s) => select(mergeThreadView(s.activeThread, row)));
}

/** `useThreadViewById` narrowed by `select`; see `useActiveThreadSelect`. */
export function useThreadViewSelect<T>(
  threadId: string | null | undefined,
  select: (thread: ThreadWithMessages | Thread | null) => T,
): T {
  const row = useThreadById(threadId);
  return useThreadStore((s) =>
    select((threadId ? mergeThreadView(s.threadDataById[threadId], row) : null) ?? row ?? null),
  );
}

// ── Imperative utility ────────────────────────────────────────────────
//
// For event handlers / effect callbacks where hooks aren't available.
// Returns the loaded payload with current row fields, or null when the
// thread's payload is not loaded.

export function getThreadById(threadId: string): ThreadWithMessages | null {
  return readThreadView(useThreadStore.getState(), threadId);
}
