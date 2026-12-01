/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Messages between two threads of one owner (openspec thread-to-thread-messages).
 */

import { db } from '../../db/index.js';
import { canRunnerActOnThread } from '../data-scope.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import { createThreadMessageService, type ThreadMessageService } from './thread-message-service.js';
import { createThreadMessageStore } from './thread-message-store.js';

export type { ThreadMessageError } from './thread-message-service.js';
export type { ThreadMessageRecord } from './thread-message-store.js';

let service: ThreadMessageService | null = null;

/** The process's thread message service, on the server's database. */
export function threadMessageService(): ThreadMessageService {
  service ??= createThreadMessageService({
    db,
    store: createThreadMessageStore(db),
    canRunnerActOnThread,
    sandboxThreadOfRunner,
    now: () => new Date(),
  });
  return service;
}
