/**
 * Spawn requests (openspec spawn-thread-on-another-runner): an agent asked to
 * start a thread in a project that another of its owner's runners serves, and
 * the owner approves or declines it on a card. Inputs of the `spawnRequests`
 * tRPC procedures and the card's view.
 */

import { z } from 'zod';

export const SPAWN_REQUEST_STATES = [
  'pending',
  'starting',
  'started',
  'failed',
  'declined',
  'expired',
  'cancelled',
] as const;
export type SpawnRequestState = (typeof SPAWN_REQUEST_STATES)[number];

/** `id` is the asking thread's: the procedure authorizes the thread first. */
export const spawnRequestInput = z
  .object({ id: z.string().min(1), requestId: z.string().min(1) })
  .strict();

/** A request as its card shows it. */
export interface SpawnRequestView {
  id: string;
  /** The thread whose agent asked. */
  threadId: string;
  projectId: string;
  projectName: string;
  /** The runner that would start the thread; null when unknown, a sandbox, or not the viewer's. */
  runnerName: string | null;
  title: string;
  prompt: string;
  mode: 'local' | 'worktree' | 'sandbox';
  /** The model the agent named; empty: the project's default. */
  model: string;
  state: SpawnRequestState;
  createdAt: string;
  expiresAt: string;
  /** The thread that started, once it did. */
  startedThreadId: string | null;
  /** The viewer is the thread's owner and the request still waits. */
  canAnswer: boolean;
}
