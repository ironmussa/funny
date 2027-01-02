import { beforeAll, describe, expect, test } from 'bun:test';

import {
  PULSE_SESSION_ROTATE_TURNS,
  PULSE_WAKE_DISALLOWED_TOOLS,
} from '@funny/shared/contracts/pulse';
import { eq } from 'drizzle-orm';
import { ok } from 'neverthrow';

import { db, dbGet, dbRun, initDatabase } from '../../db/index.js';
import { autoMigrate } from '../../db/migrate.js';
import { messages, pulsePendingEvents, threads } from '../../db/schema.js';
import { backfillPulseIndex } from '../../services/pulse/pulse-backfill.js';
import {
  enqueuePulseEvent,
  getPulseSettings,
  listPulseIndex,
  upsertPulseSettings,
} from '../../services/pulse/pulse-store.js';
import { createPulseWatcher, preparePulseTurnContext } from '../../services/pulse/pulse-watcher.js';
import type { RunnerPorts } from '../../services/runner-thread-launcher.js';
import type { postServerWake } from '../../services/server-wakes.js';

type WakeInput = Parameters<typeof postServerWake>[1];
const DUMMY_PORTS: RunnerPorts = {} as never;

async function insertThread(opts: {
  id: string;
  userId: string;
  title: string;
  status: string;
  source?: string;
  stage?: string;
  sessionId?: string | null;
}) {
  const now = new Date().toISOString();
  await dbRun(
    db.insert(threads).values({
      id: opts.id,
      userId: opts.userId,
      title: opts.title,
      mode: 'local',
      status: opts.status,
      source: opts.source ?? 'web',
      stage: opts.stage ?? 'in_progress',
      sessionId: opts.sessionId ?? null,
      createdAt: now,
      updatedAt: now,
    }),
  );
}

async function insertAssistantMessage(threadId: string, content: string) {
  await dbRun(
    db.insert(messages).values({
      id: crypto.randomUUID(),
      threadId,
      role: 'assistant',
      content,
      timestamp: new Date().toISOString(),
    }),
  );
}

describe('pulse-watcher', () => {
  beforeAll(async () => {
    await initDatabase({ sqlitePath: ':memory:' });
    await autoMigrate();
  });

  test('automatic wakes enforce PULSE_WAKE_DISALLOWED_TOOLS and deduplicate events per entity', async () => {
    const userId = `pw-wake-${crypto.randomUUID()}`;
    const pulseThreadId = `t-pulse-${crypto.randomUUID()}`;
    await insertThread({
      id: pulseThreadId,
      userId,
      title: 'Pulse',
      status: 'completed',
      source: 'pulse',
    });
    await upsertPulseSettings(userId, { threadId: pulseThreadId, paused: false });

    const pastIso = new Date(Date.now() - 5_000).toISOString();
    await enqueuePulseEvent({
      userId,
      entityType: 'factory_run',
      entityId: 'run-42',
      eventKind: 'factory_finding_waiting_approval',
      payload: {
        title: '#42 Fix login',
        summary: 'New finding reported',
        deepLink: '/factory?projects=p1',
        projectName: 'funny',
      },
      debounceMs: 0,
    });
    await enqueuePulseEvent({
      userId,
      entityType: 'factory_run',
      entityId: 'run-42',
      eventKind: 'factory_approval_waiting_approval',
      payload: {
        title: '#42 Fix login',
        summary: 'Waiting for factory approval',
        deepLink: '/factory?projects=p1',
        projectName: 'funny',
      },
      debounceMs: 0,
    });
    await dbRun(
      db
        .update(pulsePendingEvents)
        .set({ deliverAfter: pastIso })
        .where(eq(pulsePendingEvents.userId, userId)),
    );

    const sentWakes: WakeInput[] = [];
    const watcher = createPulseWatcher({
      ports: DUMMY_PORTS,
      mayStartWork: async () => true,
      sendWake: async (_ports, input) => {
        sentWakes.push(input);
        return ok(undefined);
      },
    });

    await watcher.flushDueWakes();

    expect(sentWakes).toHaveLength(1);
    const wake = sentWakes[0]!;
    expect(wake.threadId).toBe(pulseThreadId);
    expect(wake.source).toBe('pulse');
    expect(wake.disallowedTools).toEqual(PULSE_WAKE_DISALLOWED_TOOLS);
    // Deduplicated: only the latest event for run-42 appears in the wake message.
    expect(wake.content).toContain('Waiting for factory approval');
    expect(wake.content).not.toContain('New finding reported');
    expect(wake.content).toContain('[PULSE INDEX]');
  });

  test('paused Pulse still updates index with latest assistant snippet without waking the agent', async () => {
    const userId = `pw-paused-${crypto.randomUUID()}`;
    const pulseThreadId = `t-pulse-${crypto.randomUUID()}`;
    const workThreadId = `t-work-${crypto.randomUUID()}`;
    await insertThread({
      id: pulseThreadId,
      userId,
      title: 'Pulse',
      status: 'completed',
      source: 'pulse',
    });
    await insertThread({
      id: workThreadId,
      userId,
      title: 'Migrate payments',
      status: 'waiting',
    });
    await insertAssistantMessage(
      workThreadId,
      'Should I keep the legacy webhook endpoint or remove it?',
    );
    await upsertPulseSettings(userId, { threadId: pulseThreadId, paused: true });

    const emitted: string[] = [];
    const sentWakes: WakeInput[] = [];
    const watcher = createPulseWatcher({
      ports: DUMMY_PORTS,
      browserEvents: {
        toUser: (_uid, ev) => emitted.push(ev.type),
      },
      mayStartWork: async () => true,
      sendWake: async (_ports, input) => {
        sentWakes.push(input);
        return ok(undefined);
      },
    });

    await watcher.onThreadStatus(workThreadId, 'waiting');
    await watcher.flushDueWakes();

    const items = await listPulseIndex(userId);
    expect(items).toHaveLength(1);
    expect(items[0]!.summary).toContain('legacy webhook endpoint');
    expect(emitted).toContain('pulse:updated');
    expect(sentWakes).toHaveLength(0);
  });

  test('rotates SDK session at PULSE_SESSION_ROTATE_TURNS and injects recent history + index', async () => {
    const userId = `pw-rotate-${crypto.randomUUID()}`;
    const pulseThreadId = `t-pulse-${crypto.randomUUID()}`;
    await insertThread({
      id: pulseThreadId,
      userId,
      title: 'Pulse',
      status: 'completed',
      source: 'pulse',
      sessionId: 'sdk-session-old',
    });
    await insertAssistantMessage(pulseThreadId, 'Previous briefing about PR #123.');
    await upsertPulseSettings(userId, {
      threadId: pulseThreadId,
      sessionTurnCount: PULSE_SESSION_ROTATE_TURNS,
    });

    const context = await preparePulseTurnContext(userId, pulseThreadId);

    const updatedThread = await dbGet<{ sessionId: string | null }>(
      db
        .select({ sessionId: threads.sessionId })
        .from(threads)
        .where(eq(threads.id, pulseThreadId)),
    );
    const updatedSettings = await getPulseSettings(userId);
    expect(updatedThread?.sessionId).toBeNull();
    expect(updatedSettings.sessionTurnCount).toBe(1);
    expect(context).toContain('[RECENT PULSE HISTORY]');
    expect(context).toContain('Previous briefing about PR #123.');
    expect(context).toContain('[PULSE INDEX]');
  });

  test('backfillPulseIndex captures existing waiting threads with snippets and skips pulse/archived threads', async () => {
    const userId = `pw-backfill-${crypto.randomUUID()}`;
    const activeId = `t-active-${crypto.randomUUID()}`;
    const archivedId = `t-archived-${crypto.randomUUID()}`;
    const pulseId = `t-pulse-${crypto.randomUUID()}`;

    await insertThread({ id: activeId, userId, title: 'Fix billing', status: 'waiting' });
    await insertAssistantMessage(activeId, 'Need confirmation on Stripe price ID.');
    await insertThread({
      id: archivedId,
      userId,
      title: 'Old task',
      status: 'waiting',
      stage: 'archived',
    });
    await insertThread({
      id: pulseId,
      userId,
      title: 'Pulse',
      status: 'waiting',
      source: 'pulse',
    });

    const count = await backfillPulseIndex(userId);
    expect(count).toBe(1);
    const items = await listPulseIndex(userId);
    expect(items).toHaveLength(1);
    expect(items[0]!.entityId).toBe(activeId);
    expect(items[0]!.summary).toContain('Stripe price ID');
  });
});
