/**
 * @domain subdomain: Pulse
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Persistence for Pulse (`/pulse`): per-user settings, the live structured
 * `pulse_index`, and the debounced `pulse_pending_events` wake queue.
 */
import {
  PULSE_DEBOUNCE_MS,
  pulseEntityTypeSchema,
  pulseEventPayloadSchema,
  pulseItemStatusSchema,
  pulseMetaSchema,
  type PulseCounts,
  type PulseEntityType,
  type PulseEventPayload,
  type PulseIndexItem,
  type PulseItemMeta,
  type PulseItemStatus,
} from '@funny/shared/contracts/pulse';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, desc, eq, inArray, isNull, lte, ne } from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import { pulseIndex, pulsePendingEvents, pulseSettings } from '../../db/schema.js';

export interface PulseSettingsRow {
  userId: string;
  threadId: string | null;
  paused: boolean;
  sessionTurnCount: number;
  updatedAt: string;
}

export interface UpsertPulseIndexInput {
  entityType: PulseEntityType;
  entityId: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  status: PulseItemStatus;
  summary: string;
  deepLink: string;
  meta?: PulseItemMeta | null;
}

export interface PulsePendingEventRow {
  id: string;
  userId: string;
  entityType: PulseEntityType;
  entityId: string;
  eventKind: string;
  payload: PulseEventPayload;
  createdAt: string;
  deliverAfter: string;
}

function parseMeta(raw: string | null): PulseItemMeta | null {
  if (!raw) return null;
  const parsed = parseStoredJson(pulseMetaSchema, raw, 'pulse_index.meta_json');
  return parsed.ok ? parsed.value : null;
}

function parseEventPayload(raw: string, fallbackTitle: string): PulseEventPayload {
  const parsed = parseStoredJson(pulseEventPayloadSchema, raw, 'pulse_pending_events.payload_json');
  if (parsed.ok) return parsed.value;
  return { title: fallbackTitle, summary: '', deepLink: '' };
}

function parseEntityType(raw: string): PulseEntityType {
  const parsed = pulseEntityTypeSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'thread';
}

function parseItemStatus(raw: string): PulseItemStatus {
  const parsed = pulseItemStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'waiting';
}

function mapIndexRow(row: typeof pulseIndex.$inferSelect): PulseIndexItem {
  return {
    id: row.id,
    entityType: parseEntityType(row.entityType),
    entityId: row.entityId,
    projectId: row.projectId ?? null,
    projectName: row.projectName ?? null,
    title: row.title,
    status: parseItemStatus(row.status),
    summary: row.summary,
    deepLink: row.deepLink,
    meta: parseMeta(row.metaJson),
    lastEventAt: row.lastEventAt,
    seenAt: row.seenAt ?? null,
    resolvedAt: row.resolvedAt ?? null,
    updatedAt: row.updatedAt,
  };
}

export async function getPulseSettings(userId: string): Promise<PulseSettingsRow> {
  const row = await dbGet<typeof pulseSettings.$inferSelect>(
    db.select().from(pulseSettings).where(eq(pulseSettings.userId, userId)).limit(1),
  );
  if (!row) {
    return {
      userId,
      threadId: null,
      paused: false,
      sessionTurnCount: 0,
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    userId: row.userId,
    threadId: row.threadId ?? null,
    paused: row.paused === 1,
    sessionTurnCount: row.sessionTurnCount,
    updatedAt: row.updatedAt,
  };
}

export async function upsertPulseSettings(
  userId: string,
  patch: { threadId?: string | null; paused?: boolean; sessionTurnCount?: number },
): Promise<PulseSettingsRow> {
  const current = await getPulseSettings(userId);
  const now = new Date().toISOString();
  const next: PulseSettingsRow = {
    userId,
    threadId: patch.threadId !== undefined ? patch.threadId : current.threadId,
    paused: patch.paused !== undefined ? patch.paused : current.paused,
    sessionTurnCount:
      patch.sessionTurnCount !== undefined ? patch.sessionTurnCount : current.sessionTurnCount,
    updatedAt: now,
  };
  await dbRun(
    db
      .insert(pulseSettings)
      .values({
        userId: next.userId,
        threadId: next.threadId,
        paused: next.paused ? 1 : 0,
        sessionTurnCount: next.sessionTurnCount,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: pulseSettings.userId,
        set: {
          threadId: next.threadId,
          paused: next.paused ? 1 : 0,
          sessionTurnCount: next.sessionTurnCount,
          updatedAt: now,
        },
      }),
  );
  return next;
}

export async function upsertPulseIndexItem(
  userId: string,
  input: UpsertPulseIndexInput,
): Promise<PulseIndexItem> {
  const now = new Date().toISOString();
  const resolvedAt = input.status === 'resolved' ? now : null;
  const metaJson = input.meta ? JSON.stringify(input.meta) : null;
  const existing = await dbGet<typeof pulseIndex.$inferSelect>(
    db
      .select()
      .from(pulseIndex)
      .where(
        and(
          eq(pulseIndex.userId, userId),
          eq(pulseIndex.entityType, input.entityType),
          eq(pulseIndex.entityId, input.entityId),
        ),
      )
      .limit(1),
  );

  if (existing) {
    await dbRun(
      db
        .update(pulseIndex)
        .set({
          projectId: input.projectId,
          projectName: input.projectName,
          title: input.title,
          status: input.status,
          summary: input.summary,
          deepLink: input.deepLink,
          metaJson,
          lastEventAt: now,
          seenAt: input.status === 'resolved' ? existing.seenAt : null,
          resolvedAt,
          updatedAt: now,
        })
        .where(eq(pulseIndex.id, existing.id)),
    );
    const updated = await dbGet<typeof pulseIndex.$inferSelect>(
      db.select().from(pulseIndex).where(eq(pulseIndex.id, existing.id)).limit(1),
    );
    return mapIndexRow(updated ?? existing);
  }

  const id = crypto.randomUUID();
  await dbRun(
    db.insert(pulseIndex).values({
      id,
      userId,
      entityType: input.entityType,
      entityId: input.entityId,
      projectId: input.projectId,
      projectName: input.projectName,
      title: input.title,
      status: input.status,
      summary: input.summary,
      deepLink: input.deepLink,
      metaJson,
      lastEventAt: now,
      seenAt: null,
      resolvedAt,
      updatedAt: now,
    }),
  );

  return {
    id,
    entityType: input.entityType,
    entityId: input.entityId,
    projectId: input.projectId,
    projectName: input.projectName,
    title: input.title,
    status: input.status,
    summary: input.summary,
    deepLink: input.deepLink,
    meta: input.meta ?? null,
    lastEventAt: now,
    seenAt: null,
    resolvedAt,
    updatedAt: now,
  };
}

/** Silently resolves an active index item when handled outside Pulse (no wake). */
export async function resolvePulseIndexItem(
  userId: string,
  entityType: PulseEntityType,
  entityId: string,
): Promise<boolean> {
  const existing = await dbGet<typeof pulseIndex.$inferSelect>(
    db
      .select()
      .from(pulseIndex)
      .where(
        and(
          eq(pulseIndex.userId, userId),
          eq(pulseIndex.entityType, entityType),
          eq(pulseIndex.entityId, entityId),
          ne(pulseIndex.status, 'resolved'),
        ),
      )
      .limit(1),
  );
  if (!existing) return false;
  const now = new Date().toISOString();
  await dbRun(
    db
      .update(pulseIndex)
      .set({
        status: 'resolved',
        resolvedAt: now,
        seenAt: existing.seenAt ?? now,
        updatedAt: now,
      })
      .where(eq(pulseIndex.id, existing.id)),
  );
  return true;
}

export async function listPulseIndex(
  userId: string,
  opts?: { includeResolved?: boolean; entityType?: PulseEntityType; limit?: number },
): Promise<PulseIndexItem[]> {
  const conditions = [eq(pulseIndex.userId, userId)];
  if (!opts?.includeResolved) {
    conditions.push(ne(pulseIndex.status, 'resolved'));
  }
  if (opts?.entityType) {
    conditions.push(eq(pulseIndex.entityType, opts.entityType));
  }
  const rows = await dbAll<typeof pulseIndex.$inferSelect>(
    db
      .select()
      .from(pulseIndex)
      .where(and(...conditions))
      .orderBy(desc(pulseIndex.lastEventAt))
      .limit(opts?.limit ?? 100),
  );
  return rows.map(mapIndexRow);
}

export async function getPulseCounts(userId: string): Promise<PulseCounts> {
  const rows = await dbAll<typeof pulseIndex.$inferSelect>(
    db
      .select()
      .from(pulseIndex)
      .where(and(eq(pulseIndex.userId, userId), ne(pulseIndex.status, 'resolved'))),
  );
  let unread = 0;
  let threads = 0;
  let factory = 0;
  let automations = 0;
  let workflows = 0;
  for (const row of rows) {
    if (!row.seenAt) unread++;
    if (row.entityType === 'thread') threads++;
    else if (row.entityType === 'factory_run') factory++;
    else if (row.entityType === 'automation_run') automations++;
    else if (row.entityType === 'workflow_approval') workflows++;
  }
  return { total: rows.length, unread, threads, factory, automations, workflows };
}

export async function markPulseItemsSeen(
  userId: string,
  input: { itemIds?: string[]; all?: boolean },
): Promise<number> {
  const now = new Date().toISOString();
  if (input.all) {
    const active = await dbAll<typeof pulseIndex.$inferSelect>(
      db
        .select()
        .from(pulseIndex)
        .where(
          and(
            eq(pulseIndex.userId, userId),
            ne(pulseIndex.status, 'resolved'),
            isNull(pulseIndex.seenAt),
          ),
        ),
    );
    if (active.length === 0) return 0;
    await dbRun(
      db
        .update(pulseIndex)
        .set({ seenAt: now, updatedAt: now })
        .where(
          and(
            eq(pulseIndex.userId, userId),
            ne(pulseIndex.status, 'resolved'),
            isNull(pulseIndex.seenAt),
          ),
        ),
    );
    return active.length;
  }
  const ids = input.itemIds?.filter(Boolean) ?? [];
  if (ids.length === 0) return 0;
  await dbRun(
    db
      .update(pulseIndex)
      .set({ seenAt: now, updatedAt: now })
      .where(and(eq(pulseIndex.userId, userId), inArray(pulseIndex.id, ids))),
  );
  return ids.length;
}

/**
 * Enqueue a pending wake event with debounce coalescing: if an undelivered,
 * unclaimed event already exists for the same `(userId, entityType, entityId)`,
 * update it in place rather than emitting duplicate notifications.
 */
export async function enqueuePulseEvent(input: {
  userId: string;
  entityType: PulseEntityType;
  entityId: string;
  eventKind: string;
  payload: PulseEventPayload;
  debounceMs?: number;
}): Promise<void> {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const deliverAfter = new Date(nowMs + (input.debounceMs ?? PULSE_DEBOUNCE_MS)).toISOString();
  const payloadJson = JSON.stringify(input.payload);

  const existing = await dbGet<typeof pulsePendingEvents.$inferSelect>(
    db
      .select()
      .from(pulsePendingEvents)
      .where(
        and(
          eq(pulsePendingEvents.userId, input.userId),
          eq(pulsePendingEvents.entityType, input.entityType),
          eq(pulsePendingEvents.entityId, input.entityId),
          isNull(pulsePendingEvents.deliveredAt),
          isNull(pulsePendingEvents.claimedAt),
        ),
      )
      .limit(1),
  );

  if (existing) {
    await dbRun(
      db
        .update(pulsePendingEvents)
        .set({
          eventKind: input.eventKind,
          payloadJson,
          deliverAfter,
        })
        .where(eq(pulsePendingEvents.id, existing.id)),
    );
    return;
  }

  await dbRun(
    db.insert(pulsePendingEvents).values({
      id: crypto.randomUUID(),
      userId: input.userId,
      entityType: input.entityType,
      entityId: input.entityId,
      eventKind: input.eventKind,
      payloadJson,
      createdAt: now,
      deliverAfter,
      claimedAt: null,
      deliveredAt: null,
    }),
  );
}

/**
 * Claims one user's due pending events via compare-and-set so multi-process
 * servers deliver each wake batch exactly once.
 */
export async function claimDuePulseBatch(
  nowIso: string = new Date().toISOString(),
): Promise<{ userId: string; events: PulsePendingEventRow[] } | null> {
  const dueRow = await dbGet<typeof pulsePendingEvents.$inferSelect>(
    db
      .select()
      .from(pulsePendingEvents)
      .where(
        and(
          isNull(pulsePendingEvents.deliveredAt),
          isNull(pulsePendingEvents.claimedAt),
          lte(pulsePendingEvents.deliverAfter, nowIso),
        ),
      )
      .limit(1),
  );
  if (!dueRow) return null;

  const userId = dueRow.userId;
  const userRows = await dbAll<typeof pulsePendingEvents.$inferSelect>(
    db
      .select()
      .from(pulsePendingEvents)
      .where(
        and(
          eq(pulsePendingEvents.userId, userId),
          isNull(pulsePendingEvents.deliveredAt),
          isNull(pulsePendingEvents.claimedAt),
        ),
      ),
  );
  if (userRows.length === 0) return null;

  const ids = userRows.map((r) => r.id);
  const claimedAt = new Date().toISOString();
  await dbRun(
    db
      .update(pulsePendingEvents)
      .set({ claimedAt })
      .where(and(inArray(pulsePendingEvents.id, ids), isNull(pulsePendingEvents.claimedAt))),
  );

  const claimed = await dbAll<typeof pulsePendingEvents.$inferSelect>(
    db
      .select()
      .from(pulsePendingEvents)
      .where(and(inArray(pulsePendingEvents.id, ids), eq(pulsePendingEvents.claimedAt, claimedAt))),
  );
  if (claimed.length === 0) return null;

  return {
    userId,
    events: claimed.map((r) => ({
      id: r.id,
      userId: r.userId,
      entityType: parseEntityType(r.entityType),
      entityId: r.entityId,
      eventKind: r.eventKind,
      payload: parseEventPayload(r.payloadJson, r.entityId),
      createdAt: r.createdAt,
      deliverAfter: r.deliverAfter,
    })),
  };
}

export async function markPulseEventsDelivered(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  await dbRun(
    db
      .update(pulsePendingEvents)
      .set({ deliveredAt: now })
      .where(inArray(pulsePendingEvents.id, ids)),
  );
}

export async function releasePulseEventsClaim(ids: string[], retryDelayMs = 30_000): Promise<void> {
  if (ids.length === 0) return;
  const nextDeliver = new Date(Date.now() + retryDelayMs).toISOString();
  await dbRun(
    db
      .update(pulsePendingEvents)
      .set({ claimedAt: null, deliverAfter: nextDeliver })
      .where(inArray(pulsePendingEvents.id, ids)),
  );
}

/** Formats the structured `[PULSE INDEX]` context block injected into wakes and session rotations. */
export function formatPulseIndexBlock(items: PulseIndexItem[]): string {
  if (items.length === 0) {
    return '[PULSE INDEX]\nNo active pending items.\n[/PULSE INDEX]';
  }
  const lines = items.slice(0, 40).map((item) => {
    const projectTag = item.projectName ? `[${item.projectName}] ` : '';
    const unreadTag = item.seenAt ? '' : ' (unread)';
    return `- (${item.entityType} | ${item.status}${unreadTag}) ${projectTag}${item.title} — ${item.summary} [id:${item.entityId} link:${item.deepLink}]`;
  });
  return `[PULSE INDEX]\n${lines.join('\n')}\n[/PULSE INDEX]`;
}
