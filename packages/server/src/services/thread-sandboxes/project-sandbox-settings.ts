/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 *
 * Each user's sandbox for a project (change project-sandboxes): which of their
 * own provider connections new threads use, which variant (openspec
 * sandbox-variants), at what size, and whether the
 * composer starts with the sandbox on. Every read and write is scoped to the
 * calling user and to a project they own; the connection is checked against
 * its owner and the size against the provider's declared sizes.
 *
 * Whether the user's issue factory runs in the sandbox (`factorySandbox`) is
 * chosen apart from where their own new threads run (`mode`): either may use
 * the connection without the other.
 */

import { resolveSandboxSize, variantSupport } from '@funny/sandbox';
import { errorMessage } from '@funny/shared/errors';
import {
  sandboxVariantOf,
  sandboxVariantRunsReadOnly,
  type SandboxVariant,
} from '@funny/shared/sandbox-variant';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { projectSandboxSettings, threads } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { requireProjectAccess as sharedRequireProjectAccess } from '../project-access.js';
import type { InfraConnectionService } from './infra-connections.js';

/** Where a user's new threads run on a project. `sandbox` uses the connection/size. */
export type ThreadRuntimeMode = 'local' | 'worktree' | 'sandbox';

export interface ProjectSandboxView {
  projectId: string;
  connectionId: string;
  sizeId: string;
  variant: SandboxVariant;
  mode: ThreadRuntimeMode;
  /** The user's issue factory runs its threads in this sandbox (else in worktrees). */
  factorySandbox: boolean;
  /** Sandboxes also copy their work to a public repository, where anyone can read it. */
  publicBackup: boolean;
  updatedAt: string;
}

export type ProjectSandboxError =
  /** The project is not the caller's, or the connection is not theirs. */
  | { kind: 'not-found'; message: string }
  /** The caller can see the project but their role does not allow this. */
  | { kind: 'forbidden'; message: string }
  | { kind: 'invalid-size'; message: string }
  | { kind: 'invalid-variant'; message: string }
  /** The connection exists but cannot be used (undecryptable, bad config). */
  | { kind: 'connection'; message: string }
  | { kind: 'storage'; message: string };

export interface SaveProjectSandboxInput {
  mode: ThreadRuntimeMode;
  /** Required when mode is 'sandbox'; ignored (but preserved) for local/worktree. */
  connectionId?: string;
  /** Absent: the stored one, or the provider's default for a new connection. */
  sizeId?: string;
  /** Absent: the stored one, or `base` for a new connection. */
  variant?: SandboxVariant;
  /**
   * Run the factory in the sandbox. Turning it on needs a connection (the
   * given one or the stored one); absent keeps the stored choice.
   */
  factorySandbox?: boolean;
  /** Copy the work also to a public repository; absent keeps the stored choice. */
  publicBackup?: boolean;
}

type Row = typeof projectSandboxSettings.$inferSelect;

const storage = (cause: unknown): ProjectSandboxError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const toView = (row: Row): ProjectSandboxView => ({
  projectId: row.projectId,
  connectionId: row.connectionId,
  sizeId: row.sizeId,
  variant: sandboxVariantOf(row.variant),
  // SAFETY: project_sandbox_settings.mode is written only in this module, from ThreadRuntimeMode values.
  mode: row.mode as ThreadRuntimeMode,
  factorySandbox: row.factorySandbox === 1,
  publicBackup: row.publicBackup === 1,
  updatedAt: row.updatedAt,
});

const byOwner = (userId: string, projectId: string) =>
  and(eq(projectSandboxSettings.projectId, projectId), eq(projectSandboxSettings.userId, userId));

const accessErrors = {
  storage,
  notFound: (): ProjectSandboxError => ({ kind: 'not-found', message: 'Project not found' }),
  forbidden: (): ProjectSandboxError => ({
    kind: 'forbidden',
    message: 'Choosing where threads run needs contributor access to the project',
  }),
};

/**
 * The runtime is per-user: anyone who can see the project reads their own row,
 * and anyone who may start threads on it (`steer`) writes it. A viewer cannot
 * start threads, so their runtime choice would never be used.
 */
const requireProjectAccess = (userId: string, projectId: string, capability: 'view' | 'steer') =>
  sharedRequireProjectAccess(userId, projectId, capability, accessErrors);

/**
 * Drop the sandbox connection from the rows `where` selects, keeping the
 * user's runtime choice: a `worktree` (or `local`) preference survives losing
 * the sandbox, and only a `sandbox` runtime — which has nothing left to run on
 * — falls back to `local`. The factory, which has nothing left to run on
 * either, goes back to worktrees. Used when a connection is removed and when
 * the user picks "no sandbox".
 */
export async function detachSandboxConnection(
  executor: Pick<typeof db, 'update'>,
  where: SQL | undefined,
): Promise<void> {
  await executor
    .update(projectSandboxSettings)
    .set({
      connectionId: '',
      sizeId: '',
      variant: 'base',
      mode: sql`CASE WHEN ${projectSandboxSettings.mode} = 'sandbox' THEN 'local' ELSE ${projectSandboxSettings.mode} END`,
      factorySandbox: 0,
      publicBackup: 0,
      updatedAt: new Date().toISOString(),
    })
    .where(where);
}

/** Sandbox threads name their connection; the factory may use the stored one. */
const chosenConnection = (input: SaveProjectSandboxInput, existing: ProjectSandboxView | null) =>
  input.mode === 'sandbox' ? input.connectionId : (input.connectionId ?? existing?.connectionId);

/** The size and variant a save asks for, `stored` being the same connection's row. */
const chosenMachine = (input: SaveProjectSandboxInput, stored: ProjectSandboxView | null) => ({
  sizeId: input.sizeId ?? (stored?.sizeId || undefined),
  variant: input.variant ?? stored?.variant ?? 'base',
  // A machine choice is checked when it is made, also while threads run
  // locally: the composer can still turn the sandbox on.
  choosesMachine: !!input.connectionId && (!stored || input.variant !== undefined),
});

export function createProjectSandboxSettingsService(
  connections: Pick<InfraConnectionService, 'providerFor'>,
) {
  /** The size to store: the requested one if the connection's provider offers it for the variant. */
  const resolveSize = (
    userId: string,
    connectionId: string,
    requested: string | undefined,
    variant: SandboxVariant,
  ): ResultAsync<string, ProjectSandboxError> =>
    connections
      .providerFor(userId, connectionId)
      .mapErr((error): ProjectSandboxError =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        error.kind === 'not-found'
          ? { kind: 'not-found', message: 'Connection not found' }
          : error.kind === 'storage'
            ? { kind: 'storage', message: error.message }
            : { kind: 'connection', message: error.message },
      )
      .andThen(({ provider }) => {
        const caps = provider.capabilities();
        if (!variantSupport(caps, variant)) {
          return errAsync<string, ProjectSandboxError>({
            kind: 'invalid-variant',
            message: `${provider.id} has no ${variant} sandboxes`,
          });
        }
        const size = resolveSandboxSize(caps, requested, variant);
        return size
          ? okAsync<string, ProjectSandboxError>(size.id)
          : errAsync<string, ProjectSandboxError>({
              kind: 'invalid-size',
              message: `${provider.id} has no size ${requested} for ${variant} sandboxes`,
            });
      });

  /** The caller's sandbox for a project, or null when none is configured. */
  const find = (userId: string, projectId: string) =>
    ResultAsync.fromPromise(
      db.select().from(projectSandboxSettings).where(byOwner(userId, projectId)),
      storage,
    ).map(([row]) => (row ? toView(row) : null));

  return {
    get(
      userId: string,
      projectId: string,
    ): ResultAsync<ProjectSandboxView | null, ProjectSandboxError> {
      return requireProjectAccess(userId, projectId, 'view').andThen(() => find(userId, projectId));
    },

    save(
      userId: string,
      projectId: string,
      input: SaveProjectSandboxInput,
    ): ResultAsync<ProjectSandboxView, ProjectSandboxError> {
      const persist = (
        connectionId: string | undefined,
        sizeId: string | undefined,
        variant: SandboxVariant,
        factorySandbox: boolean,
        publicBackup: boolean,
      ): ResultAsync<ProjectSandboxView, ProjectSandboxError> => {
        const row: Row = {
          projectId,
          userId,
          connectionId: connectionId ?? '',
          sizeId: sizeId ?? '',
          variant,
          mode: input.mode,
          factorySandbox: factorySandbox ? 1 : 0,
          publicBackup: publicBackup ? 1 : 0,
          updatedAt: new Date().toISOString(),
        };
        const { projectId: _p, userId: _u, ...changes } = row;
        return ResultAsync.fromPromise(
          db
            .insert(projectSandboxSettings)
            .values(row)
            .onConflictDoUpdate({
              target: [projectSandboxSettings.projectId, projectSandboxSettings.userId],
              set: changes,
            }),
          storage,
        ).map(() => toView(row));
      };

      return requireProjectAccess(userId, projectId, 'steer')
        .andThen(() => find(userId, projectId))
        .andThen((existing) => {
          const factorySandbox = input.factorySandbox ?? existing?.factorySandbox ?? false;
          const publicBackup = input.publicBackup ?? existing?.publicBackup ?? false;
          const connectionId = chosenConnection(input, existing);
          const { sizeId, variant, choosesMachine } = chosenMachine(
            input,
            // The stored size and variant belong to the stored connection's provider.
            existing?.connectionId === connectionId ? existing : null,
          );
          if (factorySandbox && !sandboxVariantRunsReadOnly(variant)) {
            return errAsync<ProjectSandboxView, ProjectSandboxError>({
              kind: 'invalid-variant',
              message:
                'The issue factory cannot run in a Windows sandbox: its triage and reviews need Linux. Choose another sandbox type or turn off Factory in sandbox.',
            });
          }
          if (input.mode === 'sandbox' || factorySandbox || choosesMachine) {
            // The connection must be the caller's and the size must exist.
            if (!connectionId) {
              return errAsync<ProjectSandboxView, ProjectSandboxError>({
                kind: 'not-found',
                message: 'A sandbox connection is required',
              });
            }
            return resolveSize(userId, connectionId, sizeId, variant).andThen((size) =>
              persist(connectionId, size, variant, factorySandbox, publicBackup),
            );
          }
          // Nothing runs in the sandbox: no connection validation; keep the
          // last connection/size (or a sentinel) so the NOT NULL columns stay filled.
          return persist(connectionId, sizeId, variant, false, publicBackup);
        });
    },

    clear(userId: string, projectId: string): ResultAsync<void, ProjectSandboxError> {
      return requireProjectAccess(userId, projectId, 'steer').andThen(() =>
        ResultAsync.fromPromise(
          detachSandboxConnection(db, byOwner(userId, projectId)),
          storage,
        ).map(() => undefined),
      );
    },

    /**
     * Server-internal, for sandbox thread creation: the caller's configuration
     * for a project. Ownership of the project is checked by the launcher.
     */
    forThread(
      userId: string,
      projectId: string,
    ): ResultAsync<ProjectSandboxView | null, ProjectSandboxError> {
      return find(userId, projectId);
    },
  };
}

/**
 * Whether a thread's sandbox may copy its work to a public repository: its
 * owner's own choice for the project. What cannot be read counts as no.
 */
export async function allowsPublicBackup(threadId: string): Promise<boolean> {
  try {
    const [row] = await db
      .select({ publicBackup: projectSandboxSettings.publicBackup })
      .from(threads)
      .innerJoin(
        projectSandboxSettings,
        and(
          eq(projectSandboxSettings.projectId, threads.projectId),
          eq(projectSandboxSettings.userId, threads.userId),
        ),
      )
      .where(eq(threads.id, threadId));
    return row?.publicBackup === 1;
  } catch (error) {
    log.warn('Could not read whether a sandbox may copy to a public repository', {
      namespace: 'thread-sandboxes',
      threadId,
      error: errorMessage(error),
    });
    return false;
  }
}
