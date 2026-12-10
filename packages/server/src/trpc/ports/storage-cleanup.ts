/**
 * The `storageCleanup` tRPC group (openspec storage-cleanup): the caller's own
 * policy and last run, "Delete now", and a project's override. The procedures
 * authorized the caller (and `manage` on the project for an override).
 */
import { failure, type StorageCleanupPort } from '@funny/api';
import { ok, err } from 'neverthrow';

import { log } from '../../lib/logger.js';
import * as cleanup from '../../services/storage-cleanup/index.js';

async function state(userId: string) {
  return {
    policy: await cleanup.getPolicy(userId),
    lastReport: await cleanup.getLastReport(userId),
  };
}

export const storageCleanupPort: StorageCleanupPort = {
  async get(userId) {
    return ok(await state(userId));
  },
  async save(userId, policy) {
    await cleanup.savePolicy(userId, policy);
    void cleanup.onPolicyChanged(userId).catch((error) =>
      log.error('Storage cleanup after a policy change failed', {
        namespace: 'storage-cleanup',
        userId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return ok(await state(userId));
  },
  async runNow(userId) {
    const report = await cleanup.runNow(userId);
    if (!report) return err(failure(502, 'No runner connection: the cleanup cannot run now'));
    return ok(report);
  },
  async getProject(projectId) {
    return ok(await cleanup.getProjectOverride(projectId));
  },
  async saveProject(userId, projectId, override) {
    await cleanup.saveProjectOverride(projectId, override);
    log.info('Project worktree cleanup changed', {
      namespace: 'storage-cleanup',
      userId,
      projectId,
      mode: override.mode,
    });
    return ok(override);
  },
};
