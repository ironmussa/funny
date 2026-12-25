import type { Thread } from '@funny/shared';
import { useShallow } from 'zustand/react/shallow';

import { readThreadRow } from '@/data/threads/read';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { focusedThreadId } from '@/lib/thread-focus';
import { isScratch, runsInSandbox } from '@/lib/thread-variant';
import { useProjectStore } from '@/stores/project-store';
import { SCRATCH_TERMINAL_SCOPE_ID } from '@/stores/terminal-store';
import { useThreadViewSelect } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { readThreadView } from '@/stores/thread-view';

/**
 * Resolves the "terminal scope" — the id under which terminal tabs are
 * grouped and panel visibility is keyed. For a normal project thread this
 * is the project id; for a scratch thread there is no project, so we use
 * the synthetic {@link SCRATCH_TERMINAL_SCOPE_ID} sentinel and surface the
 * scratch thread id so the runner can derive the actual cwd.
 *
 * Also returns the focused thread's worktree path so a newly-created terminal
 * starts in that thread rather than at the project root. When no valid context
 * is selected, `scopeId` is null and callers should noop.
 */
export interface TerminalScope {
  scopeId: string | null;
  scratchThreadId: string | null;
  /** Set when the thread runs in a sandbox: its terminals open on the sandbox runner. */
  sandboxThreadId?: string;
  worktreePath: string | null;
}

type TerminalThread = Pick<Thread, 'id' | 'projectId' | 'isScratch' | 'worktreePath'> &
  Partial<Pick<Thread, 'runtime'>>;

/**
 * The focused thread's terminal. With no thread focused, the selected project's,
 * never the last thread's.
 */
export function resolveTerminalScope(
  thread: TerminalThread | null,
  selectedProjectId: string | null,
): TerminalScope {
  if (!thread) return { scopeId: selectedProjectId, scratchThreadId: null, worktreePath: null };
  if (isScratch(thread)) {
    return {
      scopeId: SCRATCH_TERMINAL_SCOPE_ID,
      scratchThreadId: thread.id,
      worktreePath: null,
    };
  }
  return {
    scopeId: thread.projectId || null,
    scratchThreadId: null,
    sandboxThreadId: runsInSandbox(thread) ? thread.id : undefined,
    worktreePath: thread.worktreePath ?? null,
  };
}

function pickTerminalThread(thread: TerminalThread | null): TerminalThread | null {
  if (!thread) return null;
  return {
    id: thread.id,
    projectId: thread.projectId,
    isScratch: thread.isScratch,
    worktreePath: thread.worktreePath,
    runtime: thread.runtime,
  };
}

export function useTerminalScope(): TerminalScope {
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  // Only the fields the scope needs: the full view changes on every streamed
  // message and re-rendered every terminal consumer.
  const thread = useThreadViewSelect(useFocusedThreadId(), useShallow(pickTerminalThread));
  return resolveTerminalScope(thread, selectedProjectId);
}

/** Imperative version for non-React callers (effect callbacks, store actions). */
export function getTerminalScope(): TerminalScope {
  const threadId = focusedThreadId();
  const thread = threadId
    ? (readThreadView(useThreadStore.getState(), threadId) ?? readThreadRow(threadId) ?? null)
    : null;
  return resolveTerminalScope(thread, useProjectStore.getState().selectedProjectId);
}
