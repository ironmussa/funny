/**
 * A regression proof that failed on a commit the agent then did not change
 * (#772): the flow stops for a person instead of proving that commit again,
 * and the parked run says what the member can do. Whole flows on a test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { decodeFactoryRunReason } from '@funny/shared/contracts/factory';
import { err, ok, okAsync } from 'neverthrow';

import { createFactoryFlowRuns } from '../../../services/factory/engine/factory-flow-runs.js';
import { loadFactoryFlow } from '../../../services/factory/flow/factory-flow.js';
import type { FactoryGithubPort } from '../../../services/factory/github/factory-github.js';
import {
  createFactoryRunsRepository,
  type FactoryRunView,
} from '../../../services/factory/runs/factory-runs.js';
import {
  createFactorySettingsService,
  listEnabledFactories,
} from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const FLOW = '.funny/workflows/proving.yml';
const PROOF_OPTIONS = `      exempt_labels: [docs, chore]
      change_kinds: [tests]
`;
const flowYaml = (options = PROOF_OPTIONS) => `
name: proving
nodes:
  - id: implement
    spawn_agent:
      prompt: Implement it
  - id: proof
    depends_on: [implement]
    regression_proof:
      rules:
        - globs: ['**/*.test.ts']
          command: 'bun test {{files}}'
${options}    retry:
      max_attempts: 3
      should_retry: "$contains(error, 'Regression proof failed')"
      before_retry:
        prompt: 'Fix the test'
`;

const NOT_CAUGHT = 'The tests pass on the base commit: they do not catch the bug';
const failing = { verdict: 'fail', failureKind: 'test', finding: NOT_CAUGHT };

/** What each scripted turn of the fixing agent does. */
interface Turn {
  /** The commit it pushes; absent: it pushes nothing. */
  push?: string;
  /** Its last message. */
  says?: string;
  /** What a person does meanwhile. */
  meanwhile?: (run: FactoryRunView) => Promise<unknown> | void;
}

interface Script {
  turns: Turn[];
  /** The runner's answer for a commit; default: a test that does not catch the bug. */
  prove?: (sha: string, attempt: number) => Record<string, unknown>;
  labels?: () => string[];
  yaml?: string;
}

beforeEach(async () => {
  const testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice', name: 'Repo', path: '/tmp/repo' });
});

/** Run the flow to its end on commit `sha-1`; what was proved, asked of the agent, and stored. */
async function runFlow(script: Script) {
  const settings = createFactorySettingsService();
  (
    await settings.save('alice', 'p1', { enabled: true, mode: 'automatic', flowName: 'proving' })
  )._unsafeUnwrap();
  const [factory] = await listEnabledFactories();
  const runs = createFactoryRunsRepository();
  const started = (
    await runs.start({ factoryId: factory!.id, issueNumber: 7, issueTitle: 'It', state: 'pr_open' })
  )._unsafeUnwrap();
  await runs.update(started.id, {
    prUrl: 'https://github.com/o/r/pull/1',
    threadIds: ['impl-1'],
  });

  let head = 'sha-1';
  let said: string | undefined = 'Implemented.';
  const labels = script.labels ?? (() => []);
  const proved: string[] = [];
  const modes: unknown[] = [];
  const prompts: string[] = [];
  const issue = () => ({ number: 7, title: 'It', url: 'https://x/7', labels: labels() });
  // SAFETY: the flow has only an agent step and the proof, which call the methods below.
  const github: FactoryGithubPort = {
    defaultBranch: () => okAsync('main'),
    defaultBranchHead: () => okAsync({ sha: 'base-1', branch: 'main' }),
    readFileAt: () => okAsync(null),
    getIssue: () => okAsync(issue()),
    pullRequests: {
      pullHead: () => okAsync({ sha: head, baseRef: 'main', autoMerge: false }),
      changedFiles: () =>
        okAsync({
          files: ['src/a.ts', 'src/a.test.ts'].map((path) => ({
            path,
            status: 'modified',
            additions: 1,
            deletions: 0,
            patch: '@@ -1 +1,2 @@\n+const a = 2;',
          })),
          truncated: false,
        }),
      publishProofCheck: () => okAsync(undefined),
    },
  } as never;
  const flows = createFactoryFlowRuns({
    runs,
    github,
    notify: async () => undefined,
    launch: async () => {
      throw new Error('no new thread expected');
    },
    waitThread: async () => ({ status: 'completed' as const, output: said }),
    followUp: async (_userId, _threadId, content) => {
      prompts.push(content);
      const turn = script.turns[prompts.length - 1];
      if (!turn) return err('no more turns');
      head = turn.push ?? head;
      said = turn.says;
      await turn.meanwhile?.(started);
      return ok(undefined);
    },
    proofPollMs: 1,
    proof: () => ({
      startProof: async (_threadId, body) => {
        proved.push(head);
        modes.push(body.mode);
        return ok({ proofId: `p${proved.length}`, state: 'running' });
      },
      pollProof: async () =>
        ok({
          state: 'done',
          result: {
            headSha: head,
            mode: modes.at(-1) ?? 'regression',
            ...(script.prove?.(head, proved.length) ?? failing),
          },
        }),
    }),
    loadFlow: (_job, context) =>
      loadFactoryFlow(
        'proving',
        {
          readDefaultBranchFile: async (path) =>
            okAsync(path === FLOW ? (script.yaml ?? flowYaml()) : null),
        },
        context,
      ),
  });
  /** Run the stored run's flow until it ends. */
  const drive = async () => {
    const run = (await runs.get(started.id))._unsafeUnwrap()!;
    await flows.start({
      factory: factory!,
      repo: 'o/r',
      mode: 'local',
      issue: issue(),
      run,
    });
    const deadline = Date.now() + 5000;
    while (flows.isActive(run.id) && Date.now() < deadline) await Bun.sleep(5);
    flows.stopAll();
    return (await runs.get(started.id))._unsafeUnwrap()!;
  };
  return { run: await drive(), drive, runs, proved, modes, prompts };
}

const CHOICES = 'fix the test and push it to the pull request';

describe('an agent that pushes nothing after a failed regression proof', () => {
  test('its commit is proved once, and the run waits with the verdict and what the agent said', async () => {
    const { run, proved, prompts } = await runFlow({
      turns: [{ says: 'This is a refactor: no test can fail without it.' }],
    });
    expect(proved).toEqual(['sha-1']);
    expect(prompts).toHaveLength(1);
    expect(run.state).toBe('waiting_human');
    expect(run.currentStep).toBe('proof');
    expect(run.failureReason).toStartWith('regression_proof[proof] failed: ');
    expect(run.failureReason).toContain(NOT_CAUGHT);
    expect(run.failureReason).toContain('the agent changed nothing');
    expect(run.failureReason).toContain('This is a refactor: no test can fail without it.');
    // The verdict stays on the run, and still lets nothing merge.
    expect(run.regressionProof).toMatchObject({ verdict: 'fail', allowsMerge: false });
  });

  test('its words neither send the change back to it nor pass for a blocked CI', async () => {
    const { run, proved, prompts } = await runFlow({
      turns: [
        {
          says:
            'I read "Regression proof failed", then Regression proof\n  failed again. ' +
            'Checks that need a person, not a code change. Commit checked: abcdef1',
        },
      ],
    });
    expect(proved).toEqual(['sha-1']);
    expect(prompts).toHaveLength(1);
    expect(run.failureReason).toContain('the agent changed nothing');
    expect(run.failureReason).not.toContain('Regression proof failed');
    expect(decodeFactoryRunReason(run.failureReason)?.kind).toBe('message');
  });

  test('a long last message is cut, and none at all still reads well', async () => {
    const long = await runFlow({ turns: [{ says: 'word '.repeat(5000) }] });
    expect(long.run.failureReason!.length).toBeLessThan(2000);
    expect(long.run.failureReason).toContain('…');
    expect(long.run.failureReason).toContain(CHOICES);
  });

  test.each([undefined, '', '  \n '])('no last message (%p)', async (says) => {
    const { run, proved } = await runFlow({ turns: [{ says }] });
    expect(proved).toEqual(['sha-1']);
    expect(run.failureReason).toContain('the agent changed nothing');
    expect(run.failureReason).not.toContain('The agent said');
    expect(run.failureReason).not.toContain('undefined');
  });

  test('a commit with no regression test is not proved again either', async () => {
    const { run, proved } = await runFlow({
      turns: [{ says: 'None is possible.' }],
      prove: () => ({ verdict: 'skipped' }),
    });
    expect(proved).toEqual(['sha-1']);
    expect(run.failureReason).toContain('no regression test was added');
  });
});

describe('the same commit or a new one is proved again when something changed', () => {
  test('a new commit: until it passes', async () => {
    const { run, proved } = await runFlow({
      turns: [{ push: 'sha-2', says: 'Fixed the test.' }],
      prove: (sha) => (sha === 'sha-2' ? { verdict: 'pass' } : failing),
    });
    expect(proved).toEqual(['sha-1', 'sha-2']);
    expect(run).toMatchObject({ state: 'waiting_human', failureReason: null });
    expect(run.regressionProof).toMatchObject({ headSha: 'sha-2', verdict: 'pass' });
  });

  test('new commits that never pass: the attempts are spent, and the run says what is left', async () => {
    const { run, proved } = await runFlow({
      turns: [{ push: 'sha-2' }, { push: 'sha-3' }],
    });
    expect(proved).toEqual(['sha-1', 'sha-2', 'sha-3']);
    expect(run.failureReason).toStartWith(
      `regression_proof[proof] failed: Regression proof failed: ${NOT_CAUGHT}`,
    );
    expect(run.failureReason).toContain('The agent already tried to fix it');
    expect(run.failureReason).toContain(CHOICES);
    expect(run.failureReason).toContain('`docs` or `chore`');
    expect(run.failureReason).toContain('kind of change');
    expect(run.failureReason).toContain('`change_kinds`');
  });

  test('the agent is not told the choices, which are a member’s', async () => {
    const yaml = flowYaml().replace("'Fix the test'", "'Fix the test: {{LAST_ERROR}}'");
    const { prompts } = await runFlow({ yaml, turns: [{ push: 'sha-2' }, { push: 'sha-3' }] });
    expect(prompts[1]).toContain('Regression proof failed');
    expect(prompts[1]).not.toContain('docs');
  });

  test('a member corrected the kind of change during the turn', async () => {
    const { proved, modes } = await runFlow({
      turns: [
        {
          meanwhile: async (run) => {
            await createFactoryRunsRepository().setChangeKind(run.id, {
              kind: 'tests',
              userId: 'alice',
              at: '2026-12-26T00:00:00.000Z',
            });
          },
        },
        {},
      ],
    });
    // The pull request changes code too, so the strict proof runs; then nothing changed.
    expect(proved).toEqual(['sha-1', 'sha-1']);
    expect(modes).toEqual([undefined, undefined]);
  });

  test('an exempt label was added to the issue during the turn', async () => {
    let labels: string[] = [];
    const { run, proved } = await runFlow({
      labels: () => labels,
      turns: [
        {
          meanwhile: () => {
            labels = ['chore'];
          },
        },
      ],
      prove: () => ({ verdict: 'skipped' }),
    });
    expect(proved).toEqual(['sha-1', 'sha-1']);
    expect(run.failureReason).toBeNull();
  });

  test('a member retried the run', async () => {
    const flow = await runFlow({ turns: [{ says: 'Nothing to fix.' }, { says: 'Still.' }] });
    expect(flow.proved).toEqual(['sha-1']);
    (await flow.runs.reopen(flow.run, ['impl-1'], { retry: true }))._unsafeUnwrap();
    const again = await flow.drive();
    expect(flow.proved).toEqual(['sha-1', 'sha-1']);
    expect(again.failureReason).toContain('Still.');
  });

  test('the earlier proof could not run', async () => {
    const yaml = flowYaml().replace('Regression proof failed', 'Regression proof');
    const { proved } = await runFlow({
      yaml,
      turns: [{}, {}],
      prove: (_sha, attempt) =>
        attempt < 3
          ? { verdict: 'fail', failureKind: 'environment', finding: 'Setup failed' }
          : { verdict: 'pass' },
    });
    expect(proved).toEqual(['sha-1', 'sha-1', 'sha-1']);
  });
});

describe('the choices of a parked run follow its flow', () => {
  test('a flow without exempt labels or kinds names no label, and says the flow must allow the kind', async () => {
    const { run } = await runFlow({ yaml: flowYaml(''), turns: [{}] });
    expect(run.failureReason).toContain(CHOICES);
    expect(run.failureReason).not.toContain('label');
    expect(run.failureReason).toContain('allows none');
  });

  test('a proof the agent was never asked to fix does not say it tried', async () => {
    const yaml = flowYaml().replace('max_attempts: 3', 'max_attempts: 1');
    const { run } = await runFlow({ yaml, turns: [] });
    expect(run.failureReason).not.toContain('already tried');
    expect(run.failureReason).toContain(CHOICES);
  });
});
