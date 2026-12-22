/**
 * The `sandboxes` tRPC group: the caller's thread sandboxes that exist at a
 * provider, for the list in Preferences > Sandboxes.
 */

import type { SandboxState } from '../sandbox-machine.js';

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
