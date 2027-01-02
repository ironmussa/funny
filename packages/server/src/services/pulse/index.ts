/**
 * @domain subdomain: Pulse
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Public entry point for the Pulse server service: starts the background
 * watcher, exposes notification hooks for automations and workflow approvals,
 * and re-exports store/thread helpers for tRPC ports and data handlers.
 */
import type { PulseItemMeta, PulseItemStatus } from '@funny/shared/contracts/pulse';

import { isActiveAccount } from '../account-state.js';
import { onFactoryChange } from '../factory/notices/index.js';
import type { BrowserEvent } from '../runner-ports.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { onThreadStatusWrite } from '../thread-status-observer.js';
import {
  createPulseWatcher,
  getOrCreatePulseThread,
  preparePulseTurnContext,
} from './pulse-watcher.js';

export {
  formatPulseIndexBlock,
  getPulseCounts,
  getPulseSettings,
  listPulseIndex,
  markPulseItemsSeen,
  resolvePulseIndexItem,
  upsertPulseIndexItem,
  upsertPulseSettings,
} from './pulse-store.js';
export { getOrCreatePulseThread, preparePulseTurnContext };

let activeWatcher: ReturnType<typeof createPulseWatcher> | null = null;

/** Starts watching Threads, Factory, Automations, and Workflows for Pulse; returns a stop function. */
export function startPulseWatcher(
  ports: RunnerPorts,
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void },
): () => void {
  const watcher = createPulseWatcher({
    ports,
    browserEvents,
    mayStartWork: (userId) => isActiveAccount(userId),
  });
  activeWatcher = watcher;
  const unsubThreads = onThreadStatusWrite(({ threadId, to }) => {
    void watcher.onThreadStatus(threadId, to);
  });
  const unsubFactory = onFactoryChange((notice) => {
    void watcher.onFactoryNotice(notice);
  });
  const stopLoop = watcher.start();
  return () => {
    activeWatcher = null;
    unsubThreads();
    unsubFactory();
    stopLoop();
  };
}

/** Notify Pulse when an automation run completes with findings or fails. */
export function notifyPulseAutomationEvent(input: {
  userId: string;
  runId: string;
  projectId: string;
  title: string;
  status: PulseItemStatus;
  summary: string;
  meta?: PulseItemMeta;
}): void {
  if (!activeWatcher) return;
  void activeWatcher.onAutomationEvent(input);
}

/** Notify Pulse when a workflow approval opens or is resolved. */
export function notifyPulseWorkflowApproval(input: {
  userId: string;
  approvalId: string;
  projectId: string | null;
  threadId: string | null;
  title: string;
  message: string;
  resolved?: boolean;
}): void {
  if (!activeWatcher) return;
  void activeWatcher.onWorkflowApproval(input);
}
