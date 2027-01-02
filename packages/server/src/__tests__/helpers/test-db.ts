/**
 * In-memory SQLite database for server package tests.
 *
 * `createTestDb()` hands out a fresh copy of a database built by the server's
 * real migrations (`autoMigrate` in `db/migrate.ts`), so tests run against the
 * tables the server has. The migrated database is built once per change of the
 * migration sources, by `test-db-template.ts` in a subprocess, and kept as a
 * snapshot in `<tmpdir>/funny-server-test-db/`; each call clones it in memory.
 * Deleting that directory makes the next call rebuild it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/bun-sqlite';

import type { AppDatabase } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { storeToken } from '../../lib/stored-token.js';

/** Where the migrated snapshots live; one file per key. */
export const TEST_DB_TEMPLATE_DIR = join(tmpdir(), 'funny-server-test-db');

const GENERATOR = join(import.meta.dir, 'test-db-template.ts');

/** The files whose content decides the migrated schema. */
const MIGRATION_SOURCES = [
  join(import.meta.dir, '../../db/migrate.ts'),
  join(import.meta.dir, '../../../../shared/src/db/migrate.ts'),
  GENERATOR,
];

function templatePath(): string {
  const hash = createHash('sha256').update(Bun.version);
  for (const file of MIGRATION_SOURCES) hash.update(readFileSync(file));
  return join(TEST_DB_TEMPLATE_DIR, `${hash.digest('hex').slice(0, 32)}.sqlite`);
}

function buildTemplate(path: string): void {
  // The snapshot is SQLite whatever database the test process is pointed at.
  const { DATABASE_URL: _ignored, ...env } = process.env;
  const result = Bun.spawnSync([process.execPath, GENERATOR, path], {
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0 || !existsSync(path)) {
    throw new Error(
      `could not build the migrated test database at ${path} (exit ${result.exitCode}):\n` +
        `${result.stderr.toString()}${result.stdout.toString()}`,
    );
  }
}

let template: Uint8Array | null = null;

/** The migrated database's bytes, built on a miss and read once per test file. */
function migratedTemplate(): Uint8Array {
  if (template) return template;
  const path = templatePath();
  if (!existsSync(path)) buildTemplate(path);
  template = readFileSync(path);
  return template;
}

/**
 * A fresh in-memory database with the schema the server's migrations build,
 * foreign keys on. Every call returns an independent database.
 */
export function createTestDb() {
  const sqlite = Database.deserialize(migratedTemplate());
  // `PRAGMA foreign_keys` belongs to the connection, not the file: set it again.
  sqlite.exec('PRAGMA foreign_keys = ON');
  return { db: drizzle(sqlite, { schema }), sqlite, schema };
}

/**
 * Install a fresh in-memory SQLite database as the server's `db`, as
 * `initDatabase({ sqlitePath: ':memory:' })` does, and return its raw
 * `bun:sqlite` handle for PRAGMA and plain SQL. Run `autoMigrate()` after it.
 */
export async function installMemoryDatabase(): Promise<Database> {
  const { createSqliteDatabase } = await import('@funny/shared/db/connection');
  const { setConnection } = await import('../../db/index.js');
  const connection = createSqliteDatabase({ mode: 'sqlite', path: ':memory:' });
  setConnection(connection);
  if (!connection.sqlite) throw new Error('the SQLite connection has no raw driver');
  return connection.sqlite;
}

// ── Seed helpers ────────────────────────────────────────────

/**
 * The database a seed writes to. Every database the tests hold has this type:
 * the `createTestDb()` handle, `createTestApp().db` and the server's `db`
 * singleton (a proxy that forwards to the installed Drizzle instance), so
 * tests pass whichever one they have, without a wrapper or a cast.
 */
type SeedDb = AppDatabase;

export function seedProject(
  db: SeedDb,
  overrides: Partial<typeof schema.projects.$inferInsert> = {},
) {
  const project = {
    id: overrides.id ?? 'test-project-1',
    name: overrides.name ?? 'Test Project',
    path: overrides.path ?? '/tmp/test-repo',
    userId: overrides.userId ?? 'user-1',
    organizationId: overrides.organizationId ?? null,
    urls: overrides.urls ?? null,
    sortOrder: overrides.sortOrder ?? 0,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
  db.insert(schema.projects).values(project).run();
  return project;
}

export function seedThread(
  db: SeedDb,
  overrides: Partial<typeof schema.threads.$inferInsert> = {},
) {
  const thread = {
    id: overrides.id ?? 'test-thread-1',
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    title: overrides.title ?? 'Test Thread',
    mode: overrides.mode ?? 'local',
    status: overrides.status ?? 'pending',
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    updatedAt: overrides.updatedAt ?? new Date().toISOString(),
    ...overrides,
  };
  db.insert(schema.threads).values(thread).run();
  return thread;
}

export function seedPipeline(
  db: SeedDb,
  overrides: Partial<typeof schema.pipelines.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const pipeline = {
    id: overrides.id ?? 'test-pipeline-1',
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    name: overrides.name ?? 'Test Pipeline',
    enabled: overrides.enabled ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
  db.insert(schema.pipelines).values(pipeline).run();
  return pipeline;
}

export function seedRunner(
  db: SeedDb,
  {
    token = 'test-token-1',
    ...overrides
  }: Partial<typeof schema.runners.$inferInsert> & { token?: string } = {},
) {
  const now = new Date().toISOString();
  const runner = {
    id: overrides.id ?? 'test-runner-1',
    name: overrides.name ?? 'Test Runner',
    hostname: overrides.hostname ?? 'localhost',
    userId: overrides.userId ?? null,
    ...storeToken(token),
    status: overrides.status ?? 'online',
    httpUrl: overrides.httpUrl ?? 'http://localhost:3002',
    registeredAt: overrides.registeredAt ?? now,
    lastHeartbeatAt: overrides.lastHeartbeatAt ?? now,
    ...overrides,
  };
  db.insert(schema.runners).values(runner).run();
  return { ...runner, token };
}

export function seedRunnerProjectAssignment(
  db: SeedDb,
  overrides: {
    runnerId?: string;
    projectId?: string;
    localPath?: string;
  } = {},
) {
  const assignment = {
    runnerId: overrides.runnerId ?? 'test-runner-1',
    projectId: overrides.projectId ?? 'test-project-1',
    localPath: overrides.localPath ?? '/tmp/test-repo',
    assignedAt: new Date().toISOString(),
  };
  db.insert(schema.runnerProjectAssignments).values(assignment).run();
  return assignment;
}

export function seedTeamProject(
  db: SeedDb,
  overrides: { teamId?: string; projectId?: string } = {},
) {
  const tp = {
    teamId: overrides.teamId ?? 'org-1',
    projectId: overrides.projectId ?? 'test-project-1',
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.teamProjects).values(tp).run();
  return tp;
}

export function seedMessage(
  db: SeedDb,
  overrides: Partial<typeof schema.messages.$inferInsert> = {},
) {
  const message = {
    id: overrides.id ?? 'test-msg-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    role: overrides.role ?? 'user',
    content: overrides.content ?? 'Hello world',
    author: overrides.author ?? null,
    images: overrides.images ?? null,
    model: overrides.model ?? null,
    timestamp: overrides.timestamp ?? new Date().toISOString(),
  };
  db.insert(schema.messages).values(message).run();
  return message;
}

export function seedThreadEvent(
  db: SeedDb,
  overrides: {
    id?: string;
    threadId?: string;
    eventType?: string;
    data?: string;
    createdAt?: string;
  } = {},
) {
  const event = {
    id: overrides.id ?? crypto.randomUUID(),
    threadId: overrides.threadId ?? 'test-thread-1',
    eventType: overrides.eventType ?? 'status_change',
    data: overrides.data ?? '{}',
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
  db.insert(schema.threadEvents).values(event).run();
  return event;
}

export function seedProjectMember(
  db: SeedDb,
  overrides: {
    projectId?: string;
    userId?: string;
    role?: string;
    localPath?: string | null;
  } = {},
) {
  const member = {
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    role: overrides.role ?? 'member',
    localPath: overrides.localPath ?? null,
    joinedAt: new Date().toISOString(),
  };
  db.insert(schema.projectMembers).values(member).run();
  return member;
}

/** Seed a Better Auth account; an account that exists is left as it is. */
export function seedUser(
  db: SeedDb,
  id: string,
  overrides: Partial<typeof schema.user.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  db.insert(schema.user)
    .values({
      id,
      name: id,
      email: `${id}@local.host`,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    })
    .onConflictDoNothing()
    .run();
}

/**
 * Seed a Better Auth org membership (`member` row), creating the user and org
 * rows its foreign keys need when missing.
 */
export function seedOrgMember(
  db: SeedDb,
  overrides: { organizationId?: string; userId?: string; role?: string } = {},
) {
  const organizationId = overrides.organizationId ?? 'org-1';
  const userId = overrides.userId ?? 'user-1';
  const now = new Date().toISOString();
  db.insert(schema.organization)
    .values({ id: organizationId, name: organizationId, createdAt: now })
    .onConflictDoNothing()
    .run();
  seedUser(db, userId);
  const row = {
    id: `m-${organizationId}-${userId}`,
    organizationId,
    userId,
    role: overrides.role ?? 'member',
    createdAt: now,
  };
  db.insert(schema.member).values(row).run();
  return row;
}

export function seedResourceGrant(
  db: SeedDb,
  overrides: {
    subjectId?: string;
    resourceType?: string;
    resourceId?: string;
    role?: string;
    grantedBy?: string;
  } = {},
) {
  const grant = {
    subjectId: overrides.subjectId ?? 'user-1',
    resourceType: overrides.resourceType ?? 'thread',
    resourceId: overrides.resourceId ?? 'test-thread-1',
    role: overrides.role ?? 'viewer',
    grantedBy: overrides.grantedBy ?? 'owner-1',
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.resourceGrants).values(grant).run();
  return grant;
}

export function seedMessageQueue(
  db: SeedDb,
  overrides: {
    id?: string;
    threadId?: string;
    content?: string;
    sortOrder?: number;
    images?: string;
  } = {},
) {
  const entry = {
    id: overrides.id ?? crypto.randomUUID(),
    threadId: overrides.threadId ?? 'test-thread-1',
    content: overrides.content ?? 'Queued message',
    sortOrder: overrides.sortOrder ?? 0,
    images: overrides.images ?? null,
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.messageQueue).values(entry).run();
  return entry;
}

export function seedStageHistory(
  db: SeedDb,
  overrides: {
    id?: string;
    threadId?: string;
    fromStage?: string | null;
    toStage?: string;
    changedAt?: string;
  } = {},
) {
  const row = {
    id: overrides.id ?? crypto.randomUUID(),
    threadId: overrides.threadId ?? 'test-thread-1',
    fromStage: overrides.fromStage ?? 'backlog',
    toStage: overrides.toStage ?? 'planning',
    changedAt: overrides.changedAt ?? new Date().toISOString(),
  };
  db.insert(schema.stageHistory).values(row).run();
  return row;
}

export function seedInviteLink(
  db: SeedDb,
  {
    token = `token-${crypto.randomUUID()}`,
    ...overrides
  }: Partial<typeof schema.inviteLinks.$inferInsert> & { token?: string } = {},
) {
  const link = {
    id: overrides.id ?? crypto.randomUUID(),
    organizationId: overrides.organizationId ?? 'org-acme',
    ...storeToken(token),
    role: overrides.role ?? 'member',
    createdBy: overrides.createdBy ?? 'admin-1',
    expiresAt: overrides.expiresAt ?? null,
    maxUses: overrides.maxUses ?? null,
    useCount: overrides.useCount ?? '0',
    revoked: overrides.revoked ?? '0',
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    ...overrides,
  };
  db.insert(schema.inviteLinks).values(link).run();
  return { ...link, token };
}

export function seedAutomation(
  db: SeedDb,
  overrides: Partial<typeof schema.automations.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const automation = {
    id: overrides.id ?? 'auto-1',
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    name: overrides.name ?? 'Nightly Review',
    prompt: overrides.prompt ?? 'Review open PRs',
    schedule: overrides.schedule ?? '0 9 * * *',
    enabled: overrides.enabled ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
  db.insert(schema.automations).values(automation).run();
  return automation;
}

export function seedAutomationRun(
  db: SeedDb,
  overrides: Partial<typeof schema.automationRuns.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const run = {
    id: overrides.id ?? 'run-1',
    automationId: overrides.automationId ?? 'auto-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    status: overrides.status ?? 'completed',
    triageStatus: overrides.triageStatus ?? 'pending',
    startedAt: overrides.startedAt ?? now,
    completedAt: overrides.completedAt ?? now,
    ...overrides,
  };
  db.insert(schema.automationRuns).values(run).run();
  return run;
}

export function seedPipelineRun(
  db: SeedDb,
  overrides: Partial<typeof schema.pipelineRuns.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const run = {
    id: overrides.id ?? 'pipeline-run-1',
    pipelineId: overrides.pipelineId ?? 'test-pipeline-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    status: overrides.status ?? 'running',
    createdAt: overrides.createdAt ?? now,
    ...overrides,
  };
  db.insert(schema.pipelineRuns).values(run).run();
  return run;
}

export function seedToolCall(
  db: SeedDb,
  overrides: {
    id?: string;
    messageId?: string;
    name?: string;
    input?: string;
    output?: string | null;
  } = {},
) {
  const row = {
    id: overrides.id ?? 'tc-1',
    messageId: overrides.messageId ?? 'test-msg-1',
    name: overrides.name ?? 'Write',
    input: overrides.input ?? JSON.stringify({ file_path: 'src/index.ts' }),
    output: overrides.output !== undefined ? overrides.output : null,
  };
  db.insert(schema.toolCalls).values(row).run();
  return row;
}

export function seedRunnerTask(
  db: SeedDb,
  overrides: {
    id?: string;
    runnerId?: string;
    threadId?: string;
    type?: string;
    status?: string;
    payload?: string;
  } = {},
) {
  const row = {
    id: overrides.id ?? 'task-1',
    runnerId: overrides.runnerId ?? 'test-runner-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    type: overrides.type ?? 'start_agent',
    payload: overrides.payload ?? JSON.stringify({ threadId: 'test-thread-1' }),
    status: overrides.status ?? 'pending',
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.runnerTasks).values(row).run();
  return row;
}
