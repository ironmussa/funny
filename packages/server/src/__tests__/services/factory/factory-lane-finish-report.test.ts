/**
 * The description of a lane's finish pull request (openspec factory-lanes,
 * D8): evidence fix by fix, from each lane pull request's own evidence
 * section; the picks an agent changed named; the CI of the head written once
 * its checks ended; and the analysis agent's Summary and Merge Danger.
 * Found in review: a finish's evidence spoke of CI in general and said
 * nothing about the errors it fixed (goliiive #2183).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { err, errAsync, ok, okAsync } from 'neverthrow';

import { normalizedPatch } from '../../../services/factory/github/factory-lane-report-reads.js';
import type { FactoryLaneReportReads, LaneCheckRun } from '../../../services/factory/host/index.js';
import {
  createLaneFinishReport,
  extractEvidence,
  gatherFinishReport,
  readBlock,
  renderFinishBody,
  type LaneFinishAnalysis,
  type LaneFinishAnalyst,
} from '../../../services/factory/lanes/factory-lane-finish-report.js';
import { createFactoryLanesRepository } from '../../../services/factory/lanes/factory-lanes.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let ids = 0;
let lanes: ReturnType<typeof createFactoryLanesRepository>;
let factoryId: string;
let sqlite: ReturnType<typeof createTestDb>['sqlite'];

beforeEach(async () => {
  const testDb = createTestDb();
  sqlite = testDb.sqlite;
  ids = 0;
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const settings = createFactorySettingsService({ newId: () => `f${++ids}` });
  (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
  lanes = createFactoryLanesRepository({ newId: () => `l${++ids}` });
});

/** A run of the lane that merged issue `issue` through pull request `pr`. */
function mergedRun(issue: number, title: string, pr: number, completedAt: string) {
  sqlite.run(
    `INSERT INTO factory_runs (id, factory_id, issue_number, issue_title, pr_url, state, started_at, completed_at, lane)
     VALUES (?, ?, ?, ?, ?, 'merged', ?, ?, 'posthog')`,
    [
      `r${issue}`,
      factoryId,
      issue,
      title,
      `https://github.com/acme/app/pull/${pr}`,
      completedAt,
      completedAt,
    ],
  );
}

const TEMPLATE_BODY = [
  'Closes #10',
  '',
  '## Summary',
  'The 503 is expected.',
  '',
  '## Evidence',
  '',
  '- **Before:** `banplus.spec.ts` fails: `4 failed | 76 passed`',
  '  **After:** all pass',
  '',
  '## Merge Danger',
  '**Door:** two-way',
].join('\n');

const OLD_BODY = [
  'Closes #11',
  '',
  '## How it was tested',
  '- **Without the fix, the test fails:** `expected 1 call, got 3`.',
  '',
  '## Decisions',
  '- none',
].join('\n');

/** Report reads over fixed answers; `body` is the finish pull request's body, written back. */
function fakeReports(over: Partial<FactoryLaneReportReads> = {}) {
  const finish = { body: '', headSha: 'h'.repeat(40) };
  const writes: string[] = [];
  const bodies: Record<number, string> = { 20: TEMPLATE_BODY, 21: OLD_BODY, 22: 'No sections.' };
  const reports: FactoryLaneReportReads = {
    pullRequest: (number) =>
      number === 91
        ? okAsync({ ...finish })
        : okAsync({ body: bodies[number] ?? '', headSha: 'x' }),
    setPullRequestBody: (_number, body) => {
      finish.body = body;
      writes.push(body);
      return okAsync(undefined);
    },
    changedFiles: () =>
      okAsync([
        { path: 'apps/frontend/src/a.ts', additions: 10, deletions: 2 },
        { path: 'apps/core/src/banplus.ts', additions: 300, deletions: 50 },
        { path: 'apps/frontend/src/b.ts', additions: 5, deletions: 0 },
      ]),
    pickPairs: () =>
      okAsync([
        { sha: 'p1'.padEnd(40, '0'), carries: 'o1'.padEnd(40, '0'), title: 'fix: one' },
        { sha: 'p2'.padEnd(40, '0'), carries: 'o2'.padEnd(40, '0'), title: 'fix: two' },
      ]),
    // The second pick differs from its lane commit: an agent settled a conflict.
    commitPatch: (sha) => okAsync(sha.startsWith('p2') ? 'changed' : 'same'),
    checkRuns: () => okAsync([]),
    ...over,
  };
  return { reports, finish, writes };
}

describe('the evidence section of a lane pull request', () => {
  test("the template's `## Evidence`, up to the next section", () => {
    expect(extractEvidence(TEMPLATE_BODY)).toBe(
      '- **Before:** `banplus.spec.ts` fails: `4 failed | 76 passed`\n  **After:** all pass',
    );
  });

  test('an older `How it was tested`, and none when the body has no such section', () => {
    expect(extractEvidence(OLD_BODY)).toBe(
      '- **Without the fix, the test fails:** `expected 1 call, got 3`.',
    );
    expect(extractEvidence('**How it was tested**\nran it\n**Decisions**\nx')).toBe('ran it');
    expect(extractEvidence('Closes #1\n\nJust a fix.')).toBeNull();
  });

  // The lane pull requests of goliiive's first finish were written in Spanish.
  test('a heading in Spanish that ends in an accented letter', () => {
    expect(
      extractEvidence('## Qué cambió\nx\n## Cómo se probó\n- falla sin el fix\n## Decisiones\ny'),
    ).toBe('- falla sin el fix');
  });
});

describe('the finish description as it opens', () => {
  async function opened() {
    mergedRun(10, '[PostHog] Banplus 503', 20, '2026-11-30T10:00:00.000Z');
    mergedRun(11, '[PostHog] Dexie closed', 21, '2026-11-30T11:00:00.000Z');
    mergedRun(12, '[PostHog] chunk', 22, '2026-11-30T12:00:00.000Z');
    const { reports } = fakeReports();
    const lane = { factoryId, name: 'posthog', branch: 'lane/posthog' };
    const input = await gatherFinishReport(reports, lane, 'qa', 'factory/finish/posthog', [], true);
    return renderFinishBody(input);
  }

  test('quotes, fix by fix, what proved it on its own pull request', async () => {
    const body = await opened();
    expect(body).toContain('#### #10 [PostHog] Banplus 503\n\nProved in #20:');
    expect(body).toContain('> - **Before:** `banplus.spec.ts` fails: `4 failed | 76 passed`');
    expect(body).toContain('#### #11 [PostHog] Dexie closed\n\nProved in #21:');
    expect(body).toContain('> - **Without the fix, the test fails:**');
  });

  test('a fix whose pull request has no evidence is named, never left out', async () => {
    expect(await opened()).toContain(
      '#### #12 [PostHog] chunk\n\n**No evidence section in #22**: read it before merging.',
    );
  });

  test('names the pick an agent changed, and groups the files by area', async () => {
    const body = await opened();
    expect(body).toContain('**Picks:** 1 of 2 commit(s) carry their lane commit unchanged.');
    expect(body).toContain('`p20000000` fix: two: **changed** while a conflict was settled');
    expect(body).toContain('- `apps/core`: 1 file(s), +300 −50');
    expect(body).toContain('- `apps/frontend`: 2 file(s), +15 −2');
    // The sections of the factory's template, CI and analysis still to come.
    for (const section of ['## Summary', '## Evidence', '## Merge Danger']) {
      expect(body).toContain(section);
    }
    expect(readBlock(body, 'ci')?.attrs).toEqual({ state: 'pending' });
    expect(readBlock(body, 'analysis')?.attrs).toEqual({
      state: 'pending',
      head: 'factory/finish/posthog',
      into: 'qa',
    });
  });

  test('two picks of one change compare equal wherever they apply', () => {
    const at = (line: number) => [
      { filename: 'a.ts', patch: `@@ -${line},2 +${line},3 @@\n ctx\n+added` },
    ];
    expect(normalizedPatch(at(10))).toBe(normalizedPatch(at(80)));
    expect(normalizedPatch(at(10))).not.toBe(
      normalizedPatch([{ filename: 'a.ts', patch: '@@ -10 +10 @@\n ctx\n+other' }]),
    );
  });
});

const ANALYSIS: LaneFinishAnalysis = {
  summary: '```text\nqa\n└── 9b1f989 Banplus 503 (#10)\n```',
  door: 'two-way',
  doorReason: 'No migration; reverting the merge undoes it.',
  blastRadius: 'moderate',
  risks: [{ area: 'Payments', risk: 'A real Banplus rejection must still fail the payment.' }],
  findings: [
    {
      axis: 'spec',
      severity: 'medium',
      title: 'Two fixes filter the same chunk error',
      path: 'src/tracker.ts',
    },
    { axis: 'standards', severity: 'low', title: 'Duplicated isChunkLoadError guard' },
  ],
};

/** An analysis agent whose thread is `turn.value` and whose answer is `answer.value`. */
function fakeAnalyst(
  turn: { value: { status: string; completedAt: string | null } | null },
  answer: { value: ReturnType<LaneFinishAnalyst['result']> extends Promise<infer R> ? R : never },
) {
  const started: Array<{ prompt: string; branch: string }> = [];
  const retired: string[] = [];
  const analyst: LaneFinishAnalyst = {
    start: async (input) => {
      started.push(input);
      return { threadId: 'an-1' };
    },
    turn: async () => turn.value,
    result: async () => answer.value,
    retire: async (threadId) => {
      retired.push(threadId);
    },
  };
  return { analyst, started, retired };
}

describe('completing an open finish pull request', () => {
  async function openLane(body: string) {
    const lane = (
      await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' })
    )._unsafeUnwrap();
    (await lanes.setFinishPullRequest(lane.id, 91))._unsafeUnwrap();
    const fake = fakeReports();
    fake.finish.body = body;
    return fake;
  }

  async function freshBody() {
    mergedRun(10, '[PostHog] Banplus 503', 20, '2026-11-30T10:00:00.000Z');
    const { reports } = fakeReports();
    const lane = { factoryId, name: 'posthog', branch: 'lane/posthog' };
    return renderFinishBody(
      await gatherFinishReport(reports, lane, 'qa', 'factory/finish/posthog', [], true),
    );
  }

  test('writes the CI once every check ended, with what failed, passed and was skipped', async () => {
    const { reports, finish, writes } = await openLane(await freshBody());
    const runs: { value: LaneCheckRun[] } = {
      value: [
        { name: 'Lint', status: 'completed', conclusion: 'success' },
        { name: 'E2E', status: 'in_progress', conclusion: null },
      ],
    };
    const report = createLaneFinishReport({
      lanes,
      reports: { ...reports, checkRuns: () => okAsync(runs.value) },
    });

    await report.tick(factoryId);
    expect(writes).toEqual([]); // a check still runs

    runs.value = [
      { name: 'Lint', status: 'completed', conclusion: 'success' },
      { name: 'Unit', status: 'completed', conclusion: 'failure' },
      { name: 'E2E', status: 'completed', conclusion: 'skipped' },
    ];
    await report.tick(factoryId);
    const ci = readBlock(finish.body, 'ci')!;
    expect(ci.attrs).toEqual({ state: 'done', sha: 'h'.repeat(40) });
    expect(ci.content).toContain('- **Failed (1):** *Unit*');
    expect(ci.content).toContain('- **Passed (1):** *Lint*');
    expect(ci.content).toContain('- **Skipped (1):** *E2E*');

    await report.tick(factoryId);
    expect(writes).toHaveLength(1); // nothing new to write
  });

  test("the analysis agent's answer becomes the Summary and the Merge Danger", async () => {
    const { reports, finish } = await openLane(await freshBody());
    const turn = { value: { status: 'running', completedAt: null as string | null } };
    const { analyst, started, retired } = fakeAnalyst(turn, { value: ok(ANALYSIS) });
    const report = createLaneFinishReport({ lanes, reports, analyst });

    await report.tick(factoryId); // starts the agent at the finish's head
    expect(started).toHaveLength(1);
    expect(started[0]!.branch).toBe('factory/finish/posthog');
    expect(started[0]!.prompt).toContain('git diff origin/qa...HEAD');
    // The lane is reviewed as a whole on the two axes, in sub-agents when it has them.
    expect(started[0]!.prompt).toContain('`spec`: does the bundle do what its issues ask');
    expect(started[0]!.prompt).toContain(
      "`standards`: does it follow the repository's written standards",
    );
    expect(started[0]!.prompt).toContain('run the two axes as two sub-agents at once');
    expect(readBlock(finish.body, 'analysis')?.attrs).toMatchObject({
      state: 'running',
      thread: 'an-1',
    });
    // The lane names the running thread, so the board can open it.
    const analysisThread = async () =>
      (await lanes.list(factoryId))._unsafeUnwrap()[0]!.finishAnalysisThreadId;
    expect(await analysisThread()).toBe('an-1');

    await report.tick(factoryId); // its turn runs
    expect(retired).toEqual([]);
    expect(await analysisThread()).toBe('an-1');

    turn.value = { status: 'completed', completedAt: '2026-11-30T18:00:00.000Z' };
    await report.tick(factoryId);
    expect(readBlock(finish.body, 'summary')?.content).toContain('9b1f989 Banplus 503 (#10)');
    const danger = readBlock(finish.body, 'danger')!.content;
    expect(danger).toContain('**Door:** two-way. No migration; reverting the merge undoes it.');
    expect(danger).toContain('**Blast Radius:** moderate');
    expect(danger).toContain(
      '- **Payments:** A real Banplus rejection must still fail the payment.',
    );
    const review = readBlock(finish.body, 'review')!.content;
    expect(review.indexOf('**Spec**')).toBeLessThan(review.indexOf('**Standards**'));
    expect(review).toContain(
      '- **medium** `src/tracker.ts`: Two fixes filter the same chunk error',
    );
    expect(review).toContain('- **low**: Duplicated isChunkLoadError guard (smell)');
    expect(readBlock(finish.body, 'analysis')?.attrs).toEqual({ state: 'done' });
    expect(retired).toEqual(['an-1']);
    expect(await analysisThread()).toBeNull();
    // The per-fix evidence stays as the server wrote it.
    expect(finish.body).toContain('Proved in #20:');
  });

  test("an unusable answer leaves the server's text, and is not asked again", async () => {
    const { reports, finish } = await openLane(await freshBody());
    const turn = { value: { status: 'completed', completedAt: '2026-11-30T18:00:00.000Z' } };
    const { analyst, started } = fakeAnalyst(turn, { value: err('no fenced json block') });
    const report = createLaneFinishReport({ lanes, reports, analyst });

    await report.tick(factoryId);
    await report.tick(factoryId);
    await report.tick(factoryId);

    expect(started).toHaveLength(1);
    expect(readBlock(finish.body, 'analysis')?.attrs).toEqual({ state: 'failed' });
    expect((await lanes.list(factoryId))._unsafeUnwrap()[0]!.finishAnalysisThreadId).toBeNull();
    expect(readBlock(finish.body, 'danger')?.content).toContain('**Door:** not assessed yet.');
  });

  test('a description a person rewrote is left alone', async () => {
    const { reports, writes } = await openLane('Reviewed by hand: see the comments.');
    const { analyst, started } = fakeAnalyst(
      { value: { status: 'completed', completedAt: null } },
      { value: ok(ANALYSIS) },
    );
    await createLaneFinishReport({
      lanes,
      reports: {
        ...reports,
        checkRuns: () => okAsync([{ name: 'Lint', status: 'completed', conclusion: 'success' }]),
      },
      analyst,
    }).tick(factoryId);

    expect(started).toEqual([]);
    expect(writes).toEqual([]);
  });

  test('a finish pull request that cannot be read is tried again on the next tick', async () => {
    const { reports, writes } = await openLane(await freshBody());
    await createLaneFinishReport({
      lanes,
      reports: {
        ...reports,
        pullRequest: () => errAsync({ kind: 'transient' as const, message: 'rate limited' }),
      },
    }).tick(factoryId);
    expect(writes).toEqual([]);
  });
});
