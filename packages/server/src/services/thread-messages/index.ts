/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Messages between two threads of one owner (openspec thread-to-thread-messages).
 */

import { err } from 'neverthrow';

import { db } from '../../db/index.js';
import { log } from '../../lib/logger.js';
import { serverActivities } from '../activities/server-activities.js';
import { canRunnerActOnThread } from '../data-scope.js';
import type { BrowserEvent } from '../runner-ports.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { postThreadFollowUp } from '../thread-follow-ups.js';
import { sandboxWaker } from '../thread-sandboxes/sandbox-lifecycle.js';
import {
  createThreadMessageDelivery,
  type ThreadMessageActivities,
  type ThreadMessageDeliveryService,
} from './thread-message-delivery.js';
import { createThreadMessageService, type ThreadMessageService } from './thread-message-service.js';
import { createThreadMessageStore } from './thread-message-store.js';

export type { ThreadMessageError } from './thread-message-service.js';

interface Configured {
  ports: RunnerPorts;
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void };
}

let configured: Configured | null = null;
let built: { service: ThreadMessageService; delivery: ThreadMessageDeliveryService } | null = null;

/**
 * Give thread messages the server's runner transport and browser events, at
 * start. Until then a message is held, and sending one keeps it held with the
 * reason.
 */
export function configureThreadMessages(deps: Configured): void {
  configured = deps;
}

const activities: ThreadMessageActivities = {
  async begin(spec) {
    const handle = serverActivities.beginServerActivity({
      kind: 'thread.message',
      userId: spec.userId,
      projectId: spec.projectId,
      threadId: spec.threadId,
      title: spec.title,
      input: { fromThreadId: spec.fromThreadId, toThreadId: spec.toThreadId },
      origin: 'system',
    });
    await handle.settled();
    return handle.id;
  },
  step: (id, label) => serverActivities.resumeServerActivity(id).step(label),
  succeed: (id, step) => serverActivities.resumeServerActivity(id).succeed(step),
  fail: (id, error) => serverActivities.resumeServerActivity(id).fail(error),
};

function build() {
  const store = createThreadMessageStore(db);
  return {
    service: createThreadMessageService({
      db,
      store,
      canRunnerActOnThread,
      sandboxThreadOfRunner,
      now: () => new Date(),
    }),
    delivery: createThreadMessageDelivery({
      db,
      store,
      activities,
      // Read at call time: before start a message is held with this reason.
      postFollowUp: (ownerId, threadId, body) =>
        configured
          ? postThreadFollowUp(configured.ports, ownerId, threadId, body, sandboxWaker())
          : Promise.resolve(err({ message: 'no runner is connected', answered: false })),
      toUser: (userId, event) => configured?.browserEvents?.toUser(userId, event),
    }),
  };
}

/** A deleted thread's messages go with it: a later thread may get its id. */
export async function forgetThreadMessages(threadId: string): Promise<void> {
  const deleted = await createThreadMessageStore(db).deleteForReceiver(threadId);
  if (deleted.isErr()) {
    log.warn('Could not delete the messages of a deleted thread', {
      namespace: 'thread-messages',
      threadId,
      error: deleted.error.message,
    });
  }
}

/** The process's thread message services, on the server's database. */
export function threadMessages(): {
  service: ThreadMessageService;
  delivery: ThreadMessageDeliveryService;
} {
  built ??= build();
  return built;
}
