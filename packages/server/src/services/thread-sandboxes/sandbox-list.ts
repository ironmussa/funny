/**
 * A user's sandboxes that exist at a provider, awake or asleep, for the list in
 * Preferences > Sandboxes. Read from this server's rows: asking the providers
 * would be slow, and the reconciler already keeps the rows true to them.
 */

import type { ListedSandboxState, ThreadSandboxSummary } from '@funny/shared/contracts/sandboxes';
import { errorMessage } from '@funny/shared/errors';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { infraConnections, projects, threads, threadSandboxes } from '../../db/schema.js';

export function listUserSandboxes(userId: string): ResultAsync<ThreadSandboxSummary[], string> {
  return ResultAsync.fromPromise(
    db
      .select({
        threadId: threadSandboxes.threadId,
        threadTitle: threads.title,
        projectId: threads.projectId,
        projectName: projects.name,
        provider: threadSandboxes.provider,
        connectionLabel: infraConnections.label,
        state: threadSandboxes.state,
        createdAt: threadSandboxes.createdAt,
      })
      .from(threadSandboxes)
      .leftJoin(threads, eq(threads.id, threadSandboxes.threadId))
      .leftJoin(projects, eq(projects.id, threads.projectId))
      .leftJoin(infraConnections, eq(infraConnections.id, threadSandboxes.connectionId))
      .where(
        and(
          eq(threadSandboxes.userId, userId),
          notInArray(threadSandboxes.state, ['failed', 'lost']),
        ),
      )
      .orderBy(desc(threadSandboxes.createdAt)),
    errorMessage,
  ).map((rows) =>
    rows.map((row) => ({
      ...row,
      // SAFETY: the store writes only machine states, and the query leaves out the final ones.
      state: row.state as ListedSandboxState,
    })),
  );
}
