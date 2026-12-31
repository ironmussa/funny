/**
 * The runner templates this server built (`sandbox_templates`), by connection.
 * The template manager deletes only these: another funny server may use the
 * same provider account.
 */

import type { TemplateLedger } from '@funny/sandbox';
import { errorMessage } from '@funny/shared/errors';
import { and, eq } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { sandboxTemplates } from '../../db/schema.js';

export const sqlTemplateLedger: TemplateLedger = {
  record: (connectionId, { ref, version }) => {
    const createdAt = new Date().toISOString();
    return ResultAsync.fromPromise(
      db
        .insert(sandboxTemplates)
        .values({ connectionId, ref, version, createdAt })
        .onConflictDoUpdate({
          target: [sandboxTemplates.connectionId, sandboxTemplates.ref],
          set: { version, createdAt },
        }),
      errorMessage,
    ).map(() => undefined);
  },

  list: (connectionId) =>
    ResultAsync.fromPromise(
      db
        .select({ ref: sandboxTemplates.ref, version: sandboxTemplates.version })
        .from(sandboxTemplates)
        .where(eq(sandboxTemplates.connectionId, connectionId))
        .orderBy(sandboxTemplates.createdAt),
      errorMessage,
    ),

  forget: (connectionId, ref) =>
    ResultAsync.fromPromise(
      db
        .delete(sandboxTemplates)
        .where(and(eq(sandboxTemplates.connectionId, connectionId), eq(sandboxTemplates.ref, ref))),
      errorMessage,
    ).map(() => undefined),
};
