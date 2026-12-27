/**
 * Server automation scheduler: scheduling lifecycle (fake cron) and run
 * bookkeeping (fake launcher, real test DB).
 */
import { describe, test, expect, beforeAll, beforeEach, afterEach, spyOn } from 'bun:test';

import { Cron } from 'croner';
import { eq } from 'drizzle-orm';

import * as schema from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import * as automationRepo from '../../services/automation-repository.js';
import {
  OCCURRENCE_CLAIM_RETENTION_MS,
  STALE_RUN_MS,
  createCronJob,
  rescheduleAutomation,
  runAutomation,
  scheduledAutomationCount,
  startAutomationScheduler,
  stopAutomationScheduler,
  unscheduleAutomation,
  type AutomationJob,
} from '../../services/automation-scheduler.js';
import * as browserEvents from '../../services/browser-events.js';
import type { StartThreadInput } from '../../services/runner-thread-launcher.js';
import {
  expectInstance,
  launchedThread,
  runnerOffline,
  unusedRunnerPorts,
  type LaunchResult,
} from '../helpers/builders-services.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedAutomation,
  seedAutomationRun,
  seedProject,
  seedProjectMember,
  seedThread,
  seedUser,
} from '../helpers/test-db.js';

const NEXT = new Date('2030-01-01T09:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
/** The occurrence after `NEXT`: what a job answers once `NEXT` has been reached. */
const FOLLOWING = new Date(NEXT.getTime() + DAY_MS);

interface FakeJob {
  /** Reach the job's next occurrence, as its timer would. */
  onTick: () => Promise<void>;
  /** Reach the SAME occurrence again, as another server process's timer would. */
  onPeerTick: () => Promise<void>;
  stopped: boolean;
}

/**
 * Fake cron: records jobs by pattern and lets the test fire them. As with
 * croner, once an occurrence is reached the job's next run is the following one.
 */
function fakeCron() {
  const live = new Map<string, FakeJob>();
  const createJob = (pattern: string, onTick: () => Promise<void>): AutomationJob => {
    if (pattern === 'not a cron') throw new Error('invalid pattern');
    let at = NEXT;
    const entry: FakeJob = {
      onTick: () => {
        at = new Date(at.getTime() + DAY_MS);
        return onTick();
      },
      onPeerTick: onTick,
      stopped: false,
    };
    live.set(pattern, entry);
    return {
      stop: () => {
        entry.stopped = true;
      },
      nextRun: () => at,
    };
  };
  return { createJob, live };
}

/** Fake launcher. On success the real launcher registers the thread row, so seed it. */
function fakeLauncher(result: 'ok' | 'offline' = 'ok', register?: (threadId: string) => void) {
  const calls: StartThreadInput[] = [];
  const launch = async (input: StartThreadInput): Promise<LaunchResult> => {
    calls.push(input);
    if (result === 'ok') register?.(`t-${calls.length}`);
    return result === 'ok'
      ? launchedThread(`t-${calls.length}`)
      : runnerOffline('No online runner found for this project');
  };
  return { calls, launch };
}

const ports = unusedRunnerPorts();

/** What the scheduler recorded as server activities. */
function fakeActivities() {
  const recorded: Array<{ spec: any; outcome: any }> = [];
  return {
    recorded,
    activities: {
      recordServerActivity: async (spec: any, outcome: any) => {
        recorded.push({ spec, outcome });
      },
    },
  };
}

describe('automation scheduler', () => {
  let t: TestApp;
  const automation = (id: string) => {
    const row = t.db.select().from(schema.automations).where(eq(schema.automations.id, id)).get();
    if (!row) throw new Error(`no automation ${id}`);
    return row;
  };
  const runs = () => t.db.select().from(schema.automationRuns).all();
  const register = (id: string) => seedThread(t.db, { id, projectId: 'p1', userId: 'alice' });

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    for (const id of ['alice', 'user-1']) seedUser(t.db, id);
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo' });
    seedProjectMember(t.db, { projectId: 'p1', userId: 'user-1', role: 'member' });
  });

  afterEach(() => stopAutomationScheduler());

  describe('scheduling', () => {
    test('two reschedules at once leave one live job', async () => {
      seedAutomation(t.db, { id: 'on', projectId: 'p1', schedule: '0 9 * * *' });
      const made: Array<{ stopped: boolean }> = [];
      const createJob = (): AutomationJob => {
        const job = { stopped: false };
        made.push(job);
        return { stop: () => (job.stopped = true), nextRun: () => NEXT };
      };
      await startAutomationScheduler({ ports, createJob, launch: fakeLauncher().launch });
      await Promise.all([rescheduleAutomation('on'), rescheduleAutomation('on')]);
      expect(made.filter((job) => !job.stopped)).toHaveLength(1);
      expect(scheduledAutomationCount()).toBe(1);
    });

    test('schedules enabled automations only, and records nextRunAt', async () => {
      seedAutomation(t.db, { id: 'on', projectId: 'p1', schedule: '0 9 * * *' });
      seedAutomation(t.db, {
        id: 'off',
        projectId: 'p1',
        schedule: '0 10 * * *',
        enabled: 0,
      });
      const cron = fakeCron();

      await startAutomationScheduler({
        ports,
        createJob: cron.createJob,
        launch: fakeLauncher().launch,
      });

      expect([...cron.live.keys()]).toEqual(['0 9 * * *']);
      expect(automation('on').nextRunAt).toBe(NEXT.toISOString());
    });

    test('does not run anything on start (no catch-up)', async () => {
      seedAutomation(t.db, {
        id: 'on',
        projectId: 'p1',
        lastRunAt: '2020-01-01T00:00:00Z',
      });
      const launcher = fakeLauncher();

      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: launcher.launch,
      });

      expect(launcher.calls).toEqual([]);
    });

    test('a tick starts a run for the automation owner', async () => {
      seedAutomation(t.db, {
        id: 'on',
        projectId: 'p1',
        userId: 'alice',
        schedule: '0 9 * * *',
      });
      const cron = fakeCron();
      const launcher = fakeLauncher('ok', register);
      await startAutomationScheduler({ ports, createJob: cron.createJob, launch: launcher.launch });

      cron.live.get('0 9 * * *')!.onTick();
      await Bun.sleep(20);

      expect(launcher.calls).toHaveLength(1);
      expect(launcher.calls[0].userId).toBe('alice');
    });

    test('a run starts with the automation’s provider, model and effort', async () => {
      seedAutomation(t.db, {
        id: 'on',
        projectId: 'p1',
        userId: 'alice',
        schedule: '0 9 * * *',
        provider: 'codex',
        model: 'gpt-5.5',
        effort: 'low',
      });
      const cron = fakeCron();
      const launcher = fakeLauncher('ok', register);
      await startAutomationScheduler({ ports, createJob: cron.createJob, launch: launcher.launch });

      cron.live.get('0 9 * * *')!.onTick();
      await Bun.sleep(20);

      expect(launcher.calls[0].body).toMatchObject({
        provider: 'codex',
        model: 'gpt-5.5',
        effort: 'low',
      });
    });

    test('a run without an effort sends none (the model’s default)', async () => {
      seedAutomation(t.db, { id: 'on', projectId: 'p1', userId: 'alice', schedule: '0 9 * * *' });
      const cron = fakeCron();
      const launcher = fakeLauncher('ok', register);
      await startAutomationScheduler({ ports, createJob: cron.createJob, launch: launcher.launch });

      cron.live.get('0 9 * * *')!.onTick();
      await Bun.sleep(20);

      expect(launcher.calls[0].body.effort).toBeUndefined();
    });

    // #185: croner's `protect` only skips a tick while the previous one's
    // promise is pending; `void fire(id)` made every tick look finished at once.
    test('a tick settles only once its run is recorded, so protect can skip overlaps', async () => {
      seedAutomation(t.db, {
        id: 'on',
        projectId: 'p1',
        userId: 'alice',
        schedule: '0 9 * * *',
      });
      const cron = fakeCron();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const inner = fakeLauncher('ok', register);
      const launch = async (input: StartThreadInput) => {
        await gate;
        return inner.launch(input);
      };
      await startAutomationScheduler({ ports, createJob: cron.createJob, launch });

      let settled = false;
      const tick = cron.live.get('0 9 * * *')!.onTick();
      expect(tick).toBeInstanceOf(Promise);
      void tick.then(() => (settled = true));
      await Bun.sleep(20);
      expect(settled).toBe(false);

      release();
      await tick;
      expect(runs()).toHaveLength(1);
    });

    test('a failing tick is logged and never becomes an unhandled rejection', async () => {
      seedAutomation(t.db, { id: 'on', projectId: 'p1', schedule: '0 9 * * *' });
      const cron = fakeCron();
      const launch = async (): Promise<LaunchResult> => {
        throw new Error('db down');
      };
      await startAutomationScheduler({ ports, createJob: cron.createJob, launch });

      const logged = spyOn(log, 'error');
      try {
        const tick = cron.live.get('0 9 * * *')!.onTick();
        expect(tick).toBeInstanceOf(Promise);
        await expect(tick).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalledWith(
          'Automation tick failed',
          expect.objectContaining({ automationId: 'on', error: 'db down' }),
        );
      } finally {
        logged.mockRestore();
      }
    });

    describe('an owner who can no longer start work in the project', () => {
      const cases: Array<[string, () => void]> = [
        ['left the project', () => t.db.delete(schema.projectMembers).run()],
        ['became a viewer', () => t.db.update(schema.projectMembers).set({ role: 'viewer' }).run()],
        ['was banned', () => setBanned(true)],
      ];
      const setBanned = (banned: boolean) =>
        t.db.update(schema.user).set({ banned }).where(eq(schema.user.id, 'user-1')).run();
      afterEach(() => setBanned(false));

      for (const [name, lose] of cases) {
        test(`${name}: the tick starts nothing and turns the automation off`, async () => {
          seedAutomation(t.db, { id: 'on', projectId: 'p1', schedule: '0 9 * * *' });
          const cron = fakeCron();
          const { calls, launch } = fakeLauncher();
          const { recorded, activities } = fakeActivities();
          await startAutomationScheduler({ ports, createJob: cron.createJob, launch, activities });
          lose();

          const job = cron.live.get('0 9 * * *')!;
          await job.onTick();

          expect(calls).toEqual([]);
          expect(automation('on').enabled).toBe(0);
          expect(job.stopped).toBe(true);
          expect(recorded.map((r) => r.spec.kind)).toEqual(['automation.unscheduled']);
        });
      }
    });

    test('croner treats the job as busy until the tick settles', async () => {
      let release!: () => void;
      const job = expectInstance(
        createCronJob('0 9 * * *', () => new Promise<void>((resolve) => (release = resolve))),
        Cron,
      );
      try {
        const run = job.trigger();
        expect(job.isBusy()).toBe(true);
        release();
        await run;
        expect(job.isBusy()).toBe(false);
      } finally {
        job.stop();
      }
    });

    describe('one run per occurrence across server processes (openspec automation-occurrence-claims)', () => {
      const start = async () => {
        seedAutomation(t.db, { id: 'on', projectId: 'p1', userId: 'alice', schedule: '0 9 * * *' });
        const cron = fakeCron();
        const launcher = fakeLauncher('ok', register);
        const { recorded, activities } = fakeActivities();
        await startAutomationScheduler({
          ports,
          createJob: cron.createJob,
          launch: launcher.launch,
          activities,
        });
        return { job: cron.live.get('0 9 * * *')!, launcher, recorded };
      };

      test('a second process reaching the same occurrence starts nothing and records no skip', async () => {
        const { job, launcher, recorded } = await start();

        await job.onTick();
        await job.onPeerTick();

        expect(launcher.calls).toHaveLength(1);
        expect(runs()).toHaveLength(1);
        expect(recorded).toEqual([]);
        expect(automation('on').nextRunAt).toBe(FOLLOWING.toISOString());
      });

      test('two processes reaching the occurrence at once start one run', async () => {
        const { job, launcher } = await start();

        await Promise.all([job.onTick(), job.onPeerTick()]);

        expect(launcher.calls).toHaveLength(1);
        expect(runs()).toHaveLength(1);
      });

      test('the next occurrence starts a run again', async () => {
        const { job, launcher } = await start();
        await job.onTick();
        t.db.update(schema.automationRuns).set({ status: 'completed' }).run();

        await job.onTick();

        expect(launcher.calls).toHaveLength(2);
      });

      test('an automation with no next run time stored is taken once', async () => {
        const { job, launcher } = await start();
        t.db.update(schema.automations).set({ nextRunAt: null }).run();

        await job.onTick();
        await job.onPeerTick();

        expect(launcher.calls).toHaveLength(1);
      });

      // Found by model checking (tla-ts): scheduling writes `next_run_at` without
      // a condition, so a process that schedules the automation just before the
      // occurrence (startup during a rolling deploy, or an edit) can move it
      // back after a peer took the occurrence, then take it again from there.
      describe('a next run time moved back after the occurrence was taken', () => {
        /** Process A takes the occurrence, then B's earlier scheduling write lands. */
        const takenThenMovedBack = async () => {
          const started = await start();
          await started.job.onTick();
          expect(automation('on').nextRunAt).toBe(FOLLOWING.toISOString());
          t.db.update(schema.automations).set({ nextRunAt: NEXT.toISOString() }).run();
          return started;
        };

        test('starts no second run, even once the first one has finished', async () => {
          const { job, launcher } = await takenThenMovedBack();
          // A's run is short, or its row is not written yet: the overlap rule sees none.
          t.db.update(schema.automationRuns).set({ status: 'completed' }).run();

          // Process B's own timer reaches the same occurrence.
          await job.onPeerTick();

          expect(launcher.calls).toHaveLength(1);
          expect(runs()).toHaveLength(1);
        });

        test('records no skip while the first run is still running', async () => {
          const { job, launcher, recorded } = await takenThenMovedBack();

          await job.onPeerTick();

          expect(launcher.calls).toHaveLength(1);
          expect(recorded).toEqual([]);
        });
      });

      // CodeRabbit on PR #666: the claim was keyed by the following occurrence
      // alone, so after a schedule edit a later occurrence with the same
      // following one collided with the earlier claim and started nothing.
      test('an occurrence after a schedule edit with the same following one still runs', async () => {
        const { job, launcher, recorded } = await start();
        await job.onTick();
        t.db.update(schema.automationRuns).set({ status: 'completed' }).run();
        // The edit schedules an occurrence between the one taken and FOLLOWING.
        const between = new Date(NEXT.getTime() + DAY_MS / 2).toISOString();
        t.db.update(schema.automations).set({ nextRunAt: between }).run();

        // Reaching it, the job's next run is FOLLOWING again.
        await job.onPeerTick();

        expect(launcher.calls).toHaveLength(2);
        expect(recorded).toEqual([]);
      });

      describe('the occurrence after a schedule edit, whose following one an earlier claim shares', () => {
        const between = new Date(NEXT.getTime() + DAY_MS / 2).toISOString();
        /** Take NEXT, finish its run, then edit the schedule so `between` comes next. */
        const editedAfterAClaim = async () => {
          const started = await start();
          await started.job.onTick();
          t.db.update(schema.automationRuns).set({ status: 'completed' }).run();
          t.db.update(schema.automations).set({ nextRunAt: between }).run();
          return started;
        };

        test('two processes reaching it at once start one run', async () => {
          const { job, launcher } = await editedAfterAClaim();

          await Promise.all([job.onPeerTick(), job.onPeerTick()]);

          expect(launcher.calls).toHaveLength(2);
          expect(runs()).toHaveLength(2);
        });

        test('it starts no second run when scheduling moves the next run time back to it', async () => {
          const { job, launcher, recorded } = await editedAfterAClaim();
          await job.onPeerTick();
          expect(launcher.calls).toHaveLength(2);
          t.db.update(schema.automationRuns).set({ status: 'completed' }).run();
          // A peer's scheduling write, computed before `between`, lands after it was taken.
          t.db.update(schema.automations).set({ nextRunAt: between }).run();

          await job.onPeerTick();

          expect(launcher.calls).toHaveLength(2);
          expect(runs()).toHaveLength(2);
          expect(recorded).toEqual([]);
        });
      });

      test('a manual run takes no occurrence: the scheduled one still runs', async () => {
        const { job, launcher } = await start();

        const manual = await runAutomation(automation('on'));
        expect(manual.isOk()).toBe(true);
        expect(automation('on').nextRunAt).toBe(NEXT.toISOString());
        t.db.update(schema.automationRuns).set({ status: 'completed' }).run();
        await job.onTick();

        expect(launcher.calls).toHaveLength(2);
      });
    });

    describe('a tick while the previous run is still going', () => {
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
      const start = async () => {
        seedAutomation(t.db, {
          id: 'on',
          projectId: 'p1',
          userId: 'alice',
          schedule: '0 9 * * *',
        });
        const cron = fakeCron();
        const launcher = fakeLauncher('ok', register);
        const { recorded, activities } = fakeActivities();
        await startAutomationScheduler({
          ports,
          createJob: cron.createJob,
          launch: launcher.launch,
          activities,
        });
        return { tick: () => cron.live.get('0 9 * * *')!.onTick(), launcher, recorded };
      };
      const previousRun = (status: string, startedAt: string) => {
        seedThread(t.db, { id: 'prev', projectId: 'p1', userId: 'alice' });
        seedAutomationRun(t.db, {
          id: 'r-prev',
          automationId: 'on',
          threadId: 'prev',
          status,
          startedAt,
          completedAt: status === 'running' ? null : startedAt,
        });
      };

      test('is skipped, and the next occurrence is still recorded', async () => {
        const { tick, launcher } = await start();
        previousRun('running', ago(60_000));
        t.db.update(schema.automations).set({ nextRunAt: null }).run();

        await tick();

        expect(launcher.calls).toEqual([]);
        expect(runs()).toHaveLength(1);
        expect(automation('on').nextRunAt).toBe(FOLLOWING.toISOString());
      });

      test('the first skip of a running run is recorded, the rest of the streak is not', async () => {
        const { tick, recorded } = await start();
        previousRun('running', ago(60_000));

        await tick();
        await tick();
        await tick();

        const skips = recorded.filter((r) => r.spec.kind === 'automation.skipped');
        expect(skips).toHaveLength(1);
        expect(skips[0]!.spec).toMatchObject({
          userId: 'alice',
          origin: 'system',
          input: { automationId: 'on' },
        });
        expect(skips[0]!.outcome).toEqual({ ok: true });
      });

      test('a skip of a later run is recorded again', async () => {
        const { tick, recorded } = await start();
        previousRun('running', ago(60_000));
        await tick();
        // The run finishes, a new one starts and runs past the next tick.
        t.db.update(schema.automationRuns).set({ status: 'completed' }).run();
        await tick();
        seedThread(t.db, { id: 'next', projectId: 'p1', userId: 'alice' });
        seedAutomationRun(t.db, {
          id: 'r-next',
          automationId: 'on',
          threadId: 'next',
          status: 'running',
          startedAt: ago(1_000),
        });
        await tick();

        expect(recorded.filter((r) => r.spec.kind === 'automation.skipped')).toHaveLength(2);
      });

      test('runs when the previous run has finished', async () => {
        const { tick, launcher } = await start();
        previousRun('completed', ago(60_000));

        await tick();

        expect(launcher.calls).toHaveLength(1);
      });

      test('runs when the previous run is stale (no completion for over a day)', async () => {
        const { tick, launcher } = await start();
        previousRun('running', ago(STALE_RUN_MS + 60_000));

        await tick();

        expect(launcher.calls).toHaveLength(1);
      });

      test('does not stop a manual run', async () => {
        const { launcher } = await start();
        previousRun('running', ago(60_000));

        const started = await runAutomation(automation('on'));

        expect(started.isOk()).toBe(true);
        expect(launcher.calls).toHaveLength(1);
      });
    });

    test('a tick for an automation disabled since scheduling does nothing', async () => {
      seedAutomation(t.db, { id: 'on', projectId: 'p1', schedule: '0 9 * * *' });
      const cron = fakeCron();
      const launcher = fakeLauncher();
      await startAutomationScheduler({ ports, createJob: cron.createJob, launch: launcher.launch });

      t.db.update(schema.automations).set({ enabled: 0 }).run();
      cron.live.get('0 9 * * *')!.onTick();
      await Bun.sleep(20);

      expect(launcher.calls).toEqual([]);
    });

    // #680: an edit reschedules only in the process that handled it, so a peer's
    // job keeps the old pattern until its own tick finds out.
    describe('a tick of a job whose schedule a peer edited', () => {
      const OLD = '0 */6 * * *';
      const NEW = '0 */2 * * *';
      const at = (hour: number) => new Date(Date.UTC(2030, 0, 1, hour));
      const occurrences: Record<string, Date[]> = {
        [OLD]: [at(6), at(12), at(18)],
        [NEW]: [at(2), at(4), at(6), at(8), at(10), at(12)],
      };

      /** Start this process with the OLD pattern; its jobs follow a clock the test moves. */
      const start = async () => {
        let clock = at(0);
        const made: Array<{ pattern: string; stopped: boolean; tick: () => Promise<void> }> = [];
        const createJob = (pattern: string, onTick: () => Promise<void>): AutomationJob => {
          if (!occurrences[pattern]) throw new Error('invalid pattern');
          const job = { pattern, stopped: false, tick: onTick };
          made.push(job);
          return {
            stop: () => (job.stopped = true),
            // Like croner, a stopped job has no next run.
            nextRun: () =>
              job.stopped ? null : (occurrences[pattern]?.find((time) => time > clock) ?? null),
          };
        };
        seedAutomation(t.db, { id: 'on', projectId: 'p1', userId: 'alice', schedule: OLD });
        const launcher = fakeLauncher('ok', register);
        const { recorded, activities } = fakeActivities();
        await startAutomationScheduler({
          ports,
          createJob,
          launch: launcher.launch,
          activities,
        });
        return {
          launcher,
          recorded,
          live: () => made.filter((job) => !job.stopped),
          /** The clock reaches `time` and the last job made for `pattern` ticks. */
          reach: (pattern: string, time: Date) => {
            clock = time;
            return made
              .filter((job) => job.pattern === pattern)
              .at(-1)!
              .tick();
          },
        };
      };
      /** What the peer that handled the edit wrote: the schedule, then its next run. */
      const editedByPeer = (schedule: string, nextRunAt: Date) =>
        t.db.update(schema.automations).set({ schedule, nextRunAt: nextRunAt.toISOString() }).run();
      const claims = () => t.db.select().from(schema.automationOccurrenceClaims).all();

      test('starts no run and follows the new schedule from then on', async () => {
        const { launcher, recorded, live, reach } = await start();
        editedByPeer(NEW, at(8));

        await reach(OLD, at(6));

        expect(launcher.calls).toEqual([]);
        expect(runs()).toEqual([]);
        expect(recorded).toEqual([]);
        expect(claims()).toEqual([]);
        expect(automation('on').nextRunAt).toBe(at(8).toISOString());
        expect(live().map((job) => job.pattern)).toEqual([NEW]);
        expect(scheduledAutomationCount()).toBe(1);

        await reach(NEW, at(8));

        expect(launcher.calls).toHaveLength(1);
        expect(automation('on').nextRunAt).toBe(at(10).toISOString());
      });

      test('leaves an occurrence both patterns have to the peer with the new job', async () => {
        const { launcher, reach } = await start();
        editedByPeer(NEW, at(6));

        await reach(OLD, at(6));
        expect(automation('on').nextRunAt).toBe(at(6).toISOString());

        // The peer's own timer, whose job had the new pattern before 06:00.
        await reach(NEW, at(6));
        await reach(NEW, at(6));

        expect(launcher.calls).toHaveLength(1);
        expect(runs()).toHaveLength(1);
        expect(automation('on').nextRunAt).toBe(at(8).toISOString());
      });

      test('racing a reschedule in this process leaves one job with the new schedule', async () => {
        const { launcher, live, reach } = await start();
        editedByPeer(NEW, at(8));

        await Promise.all([
          reach(OLD, at(6)),
          rescheduleAutomation('on'),
          reach(OLD, at(6)),
          rescheduleAutomation('on'),
        ]);

        expect(launcher.calls).toEqual([]);
        expect(live().map((job) => job.pattern)).toEqual([NEW]);
        expect(scheduledAutomationCount()).toBe(1);
        expect(automation('on').nextRunAt).toBe(at(8).toISOString());
      });

      test('a schedule that cannot be read drops the job and tells the owner', async () => {
        const { launcher, recorded, live, reach } = await start();
        editedByPeer('not a cron', at(8));

        await reach(OLD, at(6));

        expect(launcher.calls).toEqual([]);
        expect(live()).toEqual([]);
        expect(scheduledAutomationCount()).toBe(0);
        expect(recorded.map((r) => r.spec.kind)).toEqual(['automation.unscheduled']);
      });

      test('an automation a peer disabled drops the job and keeps its next run time', async () => {
        const { launcher, live, reach } = await start();
        t.db.update(schema.automations).set({ enabled: 0 }).run();

        await reach(OLD, at(6));

        expect(launcher.calls).toEqual([]);
        expect(live()).toEqual([]);
        expect(scheduledAutomationCount()).toBe(0);
        expect(automation('on').nextRunAt).toBe(at(6).toISOString());
      });

      test('an automation a peer deleted drops the job', async () => {
        const { launcher, live, reach } = await start();
        t.db.delete(schema.automations).run();

        await reach(OLD, at(6));

        expect(launcher.calls).toEqual([]);
        expect(live()).toEqual([]);
        expect(scheduledAutomationCount()).toBe(0);
      });
    });

    test('reschedule follows a schedule change; disabling clears nextRunAt', async () => {
      seedAutomation(t.db, { id: 'a', projectId: 'p1', schedule: '0 9 * * *' });
      const cron = fakeCron();
      await startAutomationScheduler({
        ports,
        createJob: cron.createJob,
        launch: fakeLauncher().launch,
      });

      t.db.update(schema.automations).set({ schedule: '0 18 * * *' }).run();
      await rescheduleAutomation('a');
      expect(cron.live.get('0 9 * * *')!.stopped).toBe(true);
      expect(cron.live.get('0 18 * * *')!.stopped).toBe(false);

      t.db.update(schema.automations).set({ enabled: 0 }).run();
      await rescheduleAutomation('a');
      expect(cron.live.get('0 18 * * *')!.stopped).toBe(true);
      expect(automation('a').nextRunAt).toBeNull();
      expect(scheduledAutomationCount()).toBe(0);
    });

    test('unschedule stops a deleted automation from firing', async () => {
      seedAutomation(t.db, { id: 'a', projectId: 'p1', schedule: '0 9 * * *' });
      const cron = fakeCron();
      await startAutomationScheduler({
        ports,
        createJob: cron.createJob,
        launch: fakeLauncher().launch,
      });

      unscheduleAutomation('a');

      expect(cron.live.get('0 9 * * *')!.stopped).toBe(true);
      expect(scheduledAutomationCount()).toBe(0);
    });

    test('an invalid schedule is skipped without breaking the others', async () => {
      seedAutomation(t.db, { id: 'bad', projectId: 'p1', schedule: 'not a cron' });
      seedAutomation(t.db, { id: 'good', projectId: 'p1', schedule: '0 9 * * *' });

      const { recorded, activities } = fakeActivities();
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher().launch,
        activities,
      });

      expect(scheduledAutomationCount()).toBe(1);
      // Its owner is told it will not run.
      expect(recorded).toHaveLength(1);
      expect(recorded[0]!.spec).toMatchObject({
        kind: 'automation.unscheduled',
        input: { automationId: 'bad', schedule: 'not a cron' },
      });
      expect(recorded[0]!.outcome.ok).toBe(false);
    });
  });

  describe('run bookkeeping', () => {
    test('a thread that ended before its run row existed completes the run', async () => {
      seedAutomation(t.db, { id: 'a1', projectId: 'p1', schedule: '0 9 * * *' });
      // The runner persisted the terminal status before the launch answered.
      const endedAtOnce = (id: string) =>
        seedThread(t.db, { id, projectId: 'p1', userId: 'alice', status: 'failed' });
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher('ok', endedAtOnce).launch,
      });
      expect((await runAutomation(automation('a1'))).isOk()).toBe(true);
      expect(runs().map((r) => r.status)).toEqual(['failed']);
    });

    // CodeRabbit on PR #666: the reconciliation after the launch rejected
    // runAutomation, so a manual trigger reported a failure for a run that had
    // started and was announced.
    test('a failed check of an ended thread is logged, and the started run is still answered', async () => {
      seedAutomation(t.db, { id: 'a1', projectId: 'p1', schedule: '0 9 * * *' });
      const endedAtOnce = (id: string) =>
        seedThread(t.db, { id, projectId: 'p1', userId: 'alice', status: 'failed' });
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher('ok', endedAtOnce).launch,
      });
      const lookup = spyOn(automationRepo, 'getRunByThreadId').mockRejectedValue(
        new Error('database unavailable'),
      );
      const logged = spyOn(log, 'error');
      try {
        const result = await runAutomation(automation('a1'));

        expect(result.isOk()).toBe(true);
        expect(result._unsafeUnwrap().threadId).toBe('t-1');
        expect(runs()).toHaveLength(1);
        expect(logged).toHaveBeenCalledWith(
          'Could not check whether the automation run already ended',
          expect.objectContaining({ automationId: 'a1', threadId: 't-1' }),
        );
      } finally {
        lookup.mockRestore();
        logged.mockRestore();
      }
    });

    test('a dispatched run is recorded as running and the thread is read-only', async () => {
      seedAutomation(t.db, {
        id: 'a',
        projectId: 'p1',
        userId: 'alice',
        prompt: 'look',
      });
      const launcher = fakeLauncher('ok', register);
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: launcher.launch,
      });

      const result = await runAutomation(automation('a'));

      const { runId, threadId } = result._unsafeUnwrap();
      expect(runs()).toEqual([
        expect.objectContaining({
          id: runId,
          threadId,
          status: 'running',
          triageStatus: 'pending',
        }),
      ]);
      expect(automation('a').lastRunAt).not.toBeNull();
      expect(launcher.calls[0].body).toMatchObject({
        projectId: 'p1',
        source: 'automation',
        mode: 'worktree',
        fromDefaultBranch: true,
        prompt: 'look',
        disallowedTools: ['Edit', 'Write', 'Bash', 'NotebookEdit'],
      });
      expect(launcher.calls[0].body).not.toHaveProperty('readOnly');
      expect(launcher.calls[0].body).not.toHaveProperty('holdAgent');
    });

    test('a Codex run is a read-only thread: Codex applies no list of denied tools', async () => {
      const launcher = fakeLauncher('ok', register);
      seedAutomation(t.db, { id: 'a', projectId: 'p1', userId: 'alice', provider: 'codex' });
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: launcher.launch,
      });

      await runAutomation(automation('a'));

      expect(launcher.calls[0].body).toMatchObject({ provider: 'codex', readOnly: true });
    });

    test("owner's runner offline → failed run in history with the reason", async () => {
      seedAutomation(t.db, { id: 'a', projectId: 'p1', userId: 'alice' });
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher('offline').launch,
      });

      const result = await runAutomation(automation('a'));

      expect(result._unsafeUnwrapErr().kind).toBe('runner-unavailable');
      const [run] = runs();
      expect(run).toMatchObject({ status: 'failed', triageStatus: 'pending' });
      expect(run.summary).toContain('No online runner found');
      expect(run.threadId).toBeNull();
      expect(t.db.select().from(schema.threads).all()).toEqual([]);
    });

    test('runs stuck in running for over a day are failed on start', async () => {
      seedAutomation(t.db, { id: 'a', projectId: 'p1' });
      seedThread(t.db, { id: 'old', projectId: 'p1' });
      seedThread(t.db, { id: 'fresh', projectId: 'p1' });
      const at = (ms: number) => new Date(Date.now() - ms).toISOString();
      t.db
        .insert(schema.automationRuns)
        .values([
          {
            id: 'r-old',
            automationId: 'a',
            threadId: 'old',
            status: 'running',
            startedAt: at(STALE_RUN_MS + 60_000),
          },
          {
            id: 'r-fresh',
            automationId: 'a',
            threadId: 'fresh',
            status: 'running',
            startedAt: at(60_000),
          },
        ])
        .run();

      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher().launch,
      });

      const byId = Object.fromEntries(runs().map((r: any) => [r.id, r.status]));
      expect(byId).toEqual({ 'r-old': 'failed', 'r-fresh': 'running' });
    });

    test('the periodic sweep prunes occurrence claims past their retention', async () => {
      seedAutomation(t.db, { id: 'a', projectId: 'p1', userId: 'alice' });
      const clock = new Date('2030-01-10T00:00:00.000Z');
      const ago = (ms: number) => new Date(clock.getTime() - ms).toISOString();
      t.db
        .insert(schema.automationOccurrenceClaims)
        .values([
          {
            automationId: 'a',
            nextRunAt: 'old',
            claimedAt: ago(OCCURRENCE_CLAIM_RETENTION_MS + 1),
          },
          { automationId: 'a', nextRunAt: 'recent', claimedAt: ago(60_000) },
        ])
        .run();
      let sweep: (() => Promise<void>) | null = null;
      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher().launch,
        now: () => clock,
        startSweep: (onSweep) => {
          sweep = onSweep;
          return { stop: () => {} };
        },
      });

      await sweep!();

      const kept = t.db.select().from(schema.automationOccurrenceClaims).all();
      expect(kept.map((c) => c.nextRunAt)).toEqual(['recent']);
    });

    test('runs that go stale while the server is up are failed by the periodic sweep (#198)', async () => {
      seedAutomation(t.db, { id: 'a', projectId: 'p1', userId: 'alice' });
      seedThread(t.db, { id: 'lost', projectId: 'p1' });
      let sweep: (() => Promise<void>) | null = null;
      let sweepStopped = false;
      let clock = new Date('2030-01-01T00:00:00.000Z');

      await startAutomationScheduler({
        ports,
        createJob: fakeCron().createJob,
        launch: fakeLauncher().launch,
        now: () => clock,
        startSweep: (onSweep) => {
          sweep = onSweep;
          return {
            stop: () => {
              sweepStopped = true;
            },
          };
        },
      });

      // The run starts after startup's sweep, and its runner never reports back.
      t.db
        .insert(schema.automationRuns)
        .values({
          id: 'r-lost',
          automationId: 'a',
          threadId: 'lost',
          status: 'running',
          startedAt: clock.toISOString(),
        })
        .run();

      const relayed = spyOn(browserEvents, 'relayToUser');
      await sweep!();
      expect(runs()[0].status).toBe('running');

      clock = new Date(clock.getTime() + STALE_RUN_MS + 60_000);
      await sweep!();
      expect(runs()[0]).toMatchObject({
        status: 'failed',
        summary: 'No completion was reported for this run',
      });
      // An open browser learns the run finished, and why, without a reload.
      expect(relayed.mock.calls.map(([, event]) => event.type)).toEqual([
        'thread:event',
        'automation:run_completed',
      ]);
      expect(relayed.mock.calls[0][0]).toBe('alice');
      expect(relayed.mock.calls[0][1]).toMatchObject({
        threadId: 'lost',
        data: {
          event: {
            type: 'automation:failed',
            data: JSON.stringify({ message: 'No completion was reported for this run' }),
          },
        },
      });
      expect(relayed.mock.calls[1][0]).toBe('alice');
      expect(relayed.mock.calls[1][1]).toMatchObject({
        type: 'automation:run_completed',
        threadId: 'lost',
        data: { automationId: 'a', runId: 'r-lost', hasFindings: false },
      });

      // A run already failed is left alone (and not announced twice).
      await sweep!();
      expect(relayed).toHaveBeenCalledTimes(2);
      relayed.mockRestore();

      stopAutomationScheduler();
      expect(sweepStopped).toBe(true);
    });
  });
});
