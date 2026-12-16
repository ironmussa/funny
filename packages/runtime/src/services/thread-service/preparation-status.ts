/**
 * Where each worktree preparation of this runner stands, by thread: what
 * `GET /api/threads/:id/setup-status` answers (openspec worktree-setup-queue,
 * D6). In memory: after a runner restart a thread still `setting_up` is
 * `unknown`, its preparation lost.
 */

export type PreparationPhase = 'creating' | 'queued' | 'running' | 'done' | 'failed';

export interface PreparationState {
  phase: PreparationPhase;
  queue?: string;
  position?: number;
}

/** How long an ended preparation is still answered. */
const KEEP_ENDED_MS = 10 * 60_000;

export function createPreparationStatus(now: () => number = Date.now) {
  const states = new Map<string, PreparationState & { endedAt?: number }>();

  const prune = () => {
    for (const [id, state] of states) {
      if (state.endedAt !== undefined && now() - state.endedAt > KEEP_ENDED_MS) states.delete(id);
    }
  };

  return {
    begin(threadId: string) {
      prune();
      states.set(threadId, { phase: 'creating' });
    },
    /** A setup progress step: a command running ends a wait. */
    observe(threadId: string, step: string, status: string) {
      const state = states.get(threadId);
      if (!state || state.endedAt !== undefined) return;
      if (step.startsWith('cmd:') && status === 'running') {
        states.set(threadId, { phase: 'running' });
      }
    },
    queued(threadId: string, queue: string, position: number) {
      const state = states.get(threadId);
      if (!state || state.endedAt !== undefined) return;
      states.set(threadId, { phase: 'queued', queue, position });
    },
    end(threadId: string, phase: 'done' | 'failed') {
      const state = states.get(threadId);
      if (!state || state.endedAt !== undefined) return;
      states.set(threadId, { phase, endedAt: now() });
    },
    get(threadId: string): PreparationState | null {
      const state = states.get(threadId);
      if (!state) return null;
      const { endedAt: _ended, ...rest } = state;
      return rest;
    },
  };
}

export const preparationStatus = createPreparationStatus();
