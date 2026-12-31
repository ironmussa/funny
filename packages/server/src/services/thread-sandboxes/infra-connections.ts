/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 *
 * Users' credentials for sandbox providers (change thread-sandboxes).
 *
 * A credential is validated against its provider before it is stored, kept
 * encrypted at rest (`lib/crypto`), and never returned to the client or
 * written to logs. Every read is scoped to the owning user.
 */

import type { SandboxError, SandboxProvider, SandboxProviderRegistry } from '@funny/sandbox';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { infraConnections, projectSandboxSettings, sandboxTemplates } from '../../db/schema.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import { detachSandboxConnection } from './project-sandbox-settings.js';

export interface InfraConnectionView {
  id: string;
  provider: string;
  label: string;
  accountLabel: string | null;
  /** Machines its owner lets it run at once; null: as many as the provider accepts. */
  maxMachines: number | null;
  createdAt: string;
  lastValidatedAt: string | null;
}

export type InfraConnectionError =
  | { kind: 'unknown-provider'; message: string }
  | { kind: 'invalid-config'; message: string }
  /** The provider refused the credential (or the account cannot be used). */
  | { kind: 'rejected'; message: string; cause: SandboxError['kind'] }
  | { kind: 'not-found'; message: string }
  | { kind: 'storage'; message: string };

type Row = typeof infraConnections.$inferSelect;

const storedConfigSchema = z.record(z.string(), z.unknown());
/** A connection's provider config: an object the provider's own schema validates. */
type ProviderConfig = z.output<typeof storedConfigSchema>;

const storage = (cause: unknown): InfraConnectionError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const toView = (row: Row): InfraConnectionView => ({
  id: row.id,
  provider: row.provider,
  label: row.label,
  accountLabel: row.accountLabel ?? null,
  maxMachines: row.maxMachines ?? null,
  createdAt: row.createdAt,
  lastValidatedAt: row.lastValidatedAt ?? null,
});

export function createInfraConnectionService(registry: SandboxProviderRegistry) {
  const instantiate = (provider: string, credential: string, config: ProviderConfig) =>
    registry
      .instantiate({ providerId: provider, credential, config })
      .mapErr((error): InfraConnectionError =>
        error.kind === 'invalid-config'
          ? { kind: 'invalid-config', message: error.message }
          : { kind: 'unknown-provider', message: `unknown provider ${error.providerId}` },
      );

  const validate = (provider: SandboxProvider) =>
    provider.validate().mapErr((error): InfraConnectionError => ({
      kind: 'rejected',
      message: error.message,
      cause: error.kind,
    }));

  const ownedRow = (userId: string, id: string): ResultAsync<Row, InfraConnectionError> =>
    ResultAsync.fromPromise(
      db
        .select()
        .from(infraConnections)
        .where(and(eq(infraConnections.id, id), eq(infraConnections.userId, userId))),
      storage,
    ).andThen(([row]) =>
      row
        ? okAsync<Row, InfraConnectionError>(row)
        : errAsync<Row, InfraConnectionError>({ kind: 'not-found', message: id }),
    );

  const providerFromRow = (row: Row): ResultAsync<SandboxProvider, InfraConnectionError> => {
    const credential = decrypt(row.credentialEnc);
    if (credential === null) {
      return errAsync({ kind: 'storage', message: 'connection credential cannot be decrypted' });
    }
    // The provider's own schema validates the shape; here we only need an object.
    const config = parseStoredJson(storedConfigSchema, row.configJson, 'infra connection config');
    if (!config.ok) return errAsync({ kind: 'invalid-config', message: config.error });
    const provider = instantiate(row.provider, credential, config.value);
    return provider.isOk() ? okAsync(provider.value) : errAsync(provider.error);
  };

  return {
    /** Validate with the provider, then store the credential encrypted. */
    add(
      userId: string,
      input: { provider: string; label: string; credential: string; config?: ProviderConfig },
    ): ResultAsync<InfraConnectionView, InfraConnectionError> {
      const provider = instantiate(input.provider, input.credential, input.config ?? {});
      if (provider.isErr()) return errAsync(provider.error);
      return validate(provider.value).andThen(({ accountLabel }) => {
        const now = new Date().toISOString();
        const row: Row = {
          id: nanoid(),
          userId,
          provider: input.provider,
          label: input.label,
          configJson: JSON.stringify(input.config ?? {}),
          credentialEnc: encrypt(input.credential),
          accountLabel,
          maxMachines: null,
          createdAt: now,
          lastValidatedAt: now,
        };
        return ResultAsync.fromPromise(db.insert(infraConnections).values(row), storage).map(() =>
          toView(row),
        );
      });
    },

    list(userId: string): ResultAsync<InfraConnectionView[], InfraConnectionError> {
      return ResultAsync.fromPromise(
        db.select().from(infraConnections).where(eq(infraConnections.userId, userId)),
        storage,
      ).map((rows) => rows.map(toView));
    },

    /**
     * Also detaches it from the project sandboxes that use it (change
     * project-sandboxes), keeping each project's runtime choice, and forgets the templates built
     * with it: without its credential they can no longer be deleted.
     */
    remove(userId: string, id: string): ResultAsync<void, InfraConnectionError> {
      return ownedRow(userId, id).andThen(() =>
        ResultAsync.fromPromise(
          db.transaction(async (tx) => {
            await detachSandboxConnection(
              tx,
              and(
                eq(projectSandboxSettings.connectionId, id),
                eq(projectSandboxSettings.userId, userId),
              ),
            );
            await tx
              .delete(infraConnections)
              .where(and(eq(infraConnections.id, id), eq(infraConnections.userId, userId)));
            // Last: SQLite commits each write, and records without a connection do no harm.
            await tx.delete(sandboxTemplates).where(eq(sandboxTemplates.connectionId, id));
          }),
          storage,
        ).map(() => undefined),
      );
    },

    /** Rename a connection or set its maximum; the credential and provider stay as they are. */
    update(
      userId: string,
      id: string,
      changes: { label?: string; maxMachines?: number | null },
    ): ResultAsync<InfraConnectionView, InfraConnectionError> {
      return ownedRow(userId, id).andThen((row) =>
        ResultAsync.fromPromise(
          db
            .update(infraConnections)
            .set(changes)
            .where(and(eq(infraConnections.id, id), eq(infraConnections.userId, userId))),
          storage,
        ).map(() => toView({ ...row, ...changes })),
      );
    },

    /** Re-validate a stored credential and record when it last worked. */
    test(userId: string, id: string): ResultAsync<InfraConnectionView, InfraConnectionError> {
      return ownedRow(userId, id).andThen((row) =>
        providerFromRow(row)
          .andThen(validate)
          .andThen(({ accountLabel }) => {
            const lastValidatedAt = new Date().toISOString();
            return ResultAsync.fromPromise(
              db
                .update(infraConnections)
                .set({ accountLabel, lastValidatedAt })
                .where(eq(infraConnections.id, id)),
              storage,
            ).map(() => toView({ ...row, accountLabel, lastValidatedAt }));
          }),
      );
    },

    /** Server-internal: a live provider client for the user's connection. */
    providerFor(
      userId: string,
      id: string,
    ): ResultAsync<{ connectionId: string; provider: SandboxProvider }, InfraConnectionError> {
      return ownedRow(userId, id).andThen((row) =>
        providerFromRow(row).map((provider) => ({ connectionId: row.id, provider })),
      );
    },
  };
}

export type InfraConnectionService = ReturnType<typeof createInfraConnectionService>;
