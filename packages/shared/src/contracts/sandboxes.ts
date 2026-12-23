/**
 * The `sandboxes` tRPC group: the caller's thread sandboxes that exist at a
 * provider, for the list in Preferences > Sandboxes.
 */

import type { SandboxState } from '../sandbox-machine.js';

/** The most machines a connection's owner may let it run at once. */
export const MAX_CONNECTION_MACHINES = 1000;

/** States of a sandbox whose machine is gone or never worked: it is not listed. */
export type ListedSandboxState = Exclude<SandboxState, 'failed' | 'lost'>;

export interface ThreadSandboxSummary {
  threadId: string;
  /** Null when the thread is gone and its machine is still being removed. */
  threadTitle: string | null;
  projectId: string | null;
  projectName: string | null;
  provider: string;
  /** Null when the connection it was created with was removed. */
  connectionLabel: string | null;
  state: ListedSandboxState;
  createdAt: string;
}
