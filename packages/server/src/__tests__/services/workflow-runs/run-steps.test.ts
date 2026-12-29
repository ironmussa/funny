import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { getRun } from '../../../services/workflow-runs/run-store.js';
import { OUTCOME_UNKNOWN } from '../../../services/workflow-runs/runner-step.js';
import { answer, ended, executionsOf, runHarness, runOf, until } from './driver-harness.js';

type Harness = Awaited<ReturnType<typeof runHarness>>;
let h: Harness;
beforeEach(async () => {
  h = await runHarness();
});
afterEach(() => h.close());

const TWO_AGENTS = `
name: w
nodes:
  - id: first
    spawn_agent: { prompt: "First: {{prompt}}" }
  - id: second
    depends_on: [first]
    spawn_agent: { prompt: "Second after {{first.output}}" }
`;

const COMMAND = `
name: w
nodes:
  - id: check
    run_command: { command: "make check" }
`;

const STRUCTURED = `
name: w
nodes:
  - id: ask
    spawn_agent:
      prompt: Is it fine?
      output_format:
        type: object
        properties: { verdict: { type: string } }
        required: [verdict]
  - id: use
    depends_on: [ask]
    run_command: { command: "echo {{ask.json.verdict}}" }
`;

/** Every agent answers at once with what `reply` says. */
function agentsAnswer(reply: (prompt: string) => string | undefined) {
  h.runner.agent = async (threadId, prompt) => {
    const text = reply(prompt);
    if (text !== undefined) await answer(threadId, text);
  };
}

describe('agent steps', () => {
  test('run on child threads of the run, and later steps read their answer', async () => {
    agentsAnswer((prompt) => (prompt.startsWith('First') ? 'A' : 'B'));
    await h.server('s1').start(runOf('r1', TWO_AGENTS));
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.created.map((body) => body.prompt)).toEqual(['First: do it', 'Second after A']);
    expect(h.runner.created[0]).toMatchObject({
      projectId: 'p1',
      parentThreadId: 't1',
      mode: 'local',
      permissionMode: 'autoEdit',
    });
  });

  test('a restart while the second agent works repeats nothing and starts no thread', async () => {
    agentsAnswer((prompt) => (prompt.startsWith('First') ? 'A' : undefined));
    const before = h.server('s1');
    await before.start(runOf('r1', TWO_AGENTS));
    await until(() => h.runner.created.length === 2);
    await before.stop();
    expect((await getRun('r1'))?.status).toBe('running');

    const after = h.server('s2');
    await after.sweep();
    await answer(String(h.runner.created[1]!.id), 'B');
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.created).toHaveLength(2);
    expect(h.runner.stopped).toEqual([]);
  });

  test.each(['before', 'after'] as const)(
    'a server that stops %s the runner created the thread leaves one',
    async (moment) => {
      agentsAnswer(() => undefined);
      const before = h.server('s1');
      if (moment === 'before') h.runner.online = false;
      await before.start(runOf('r1', TWO_AGENTS));
      await until(async () => (await executionsOf('r1'))[0]?.data?.includes('threadId') ?? false);
      if (moment === 'after') await until(() => h.runner.created.length === 1);
      await before.stop();
      h.runner.online = true;

      agentsAnswer((prompt) => (prompt.startsWith('First') ? 'A' : 'B'));
      await h.server('s2').sweep();
      await until(() => h.runner.created.length > 0);
      if (moment === 'after') await answer(String(h.runner.created[0]!.id), 'A');
      await ended('r1');
      const firsts = h.runner.created.filter((body) => String(body.prompt).startsWith('First'));
      expect(firsts).toHaveLength(1);
      expect((await getRun('r1'))?.status).toBe('completed');
    },
  );

  test('a failed agent fails the run, and resuming it starts another one', async () => {
    h.runner.agent = (threadId) => void h.runner.gateway.stopThread('alice', threadId);
    const driver = h.server('s1');
    await driver.start(runOf('r1', TWO_AGENTS));
    await ended('r1');
    expect((await getRun('r1'))?.error).toContain('was stopped');

    agentsAnswer(() => 'fine');
    await driver.settled('r1');
    expect(await driver.resume('r1')).toBe(true);
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.created).toHaveLength(3);
  });

  test('a retry after a restart does not repeat the try or the fixer that ended', async () => {
    const yaml = `
name: w
nodes:
  - id: check
    run_command: { command: "make check" }
    retry:
      max_attempts: 2
      delay_ms: 0
      before_retry: { prompt: "Fix {{LAST_ERROR}}" }
`;
    h.runner.onStep = () =>
      h.runner.startedActions.length === 1
        ? { state: 'done', result: { ok: false, error: 'red' } }
        : undefined;
    agentsAnswer(() => 'fixed');
    const before = h.server('s1');
    await before.start(runOf('r1', yaml));
    await until(() => h.runner.startedActions.length === 2);
    await before.stop();

    await h.server('s2').sweep();
    await Bun.sleep(30);
    for (const step of h.runner.steps.values()) {
      if (step.answer.state === 'running') {
        step.answer = { state: 'done', result: { ok: true, output: 'green' } };
      }
    }
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.startedActions).toHaveLength(2);
    expect(h.runner.created).toHaveLength(1);
    expect(h.runner.created[0]!.prompt).toContain('red');
  });
});

describe('runner steps', () => {
  test('a restarted server reads the result of the command it had started', async () => {
    h.runner.onStep = () => undefined;
    const before = h.server('s1');
    await before.start(runOf('r1', COMMAND));
    await until(() => h.runner.steps.size === 1);
    await before.stop();
    expect(h.runner.stopped).toEqual([]);

    const [step] = h.runner.steps.values();
    step!.answer = { state: 'done', result: { ok: true, output: 'green' } };
    await h.server('s2').sweep();
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.startedActions).toEqual([
      { kind: 'command', command: 'make check', cwd: '.', timeoutMs: undefined },
    ]);
  });

  test('a command the restarted runner lost fails as unknown, and only a resume repeats it', async () => {
    h.runner.onStep = () => undefined;
    const driver = h.server('s1');
    await driver.start(runOf('r1', COMMAND));
    await until(() => h.runner.steps.size === 1);
    h.runner.restart();
    await ended('r1');
    expect((await getRun('r1'))?.error).toContain(OUTCOME_UNKNOWN);
    expect(h.runner.startedActions).toHaveLength(1);

    h.runner.onStep = () => ({ state: 'done', result: { ok: true } });
    await driver.settled('r1');
    await driver.resume('r1');
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.startedActions).toHaveLength(2);
  });

  test('a commit started again after a lost result says so to the runner', async () => {
    h.runner.onStep = () => undefined;
    const driver = h.server('s1');
    const COMMIT = `
name: w
nodes:
  - id: save
    git_commit: { message: Save it }
`;
    await driver.start(runOf('r1', COMMIT));
    await until(() => h.runner.steps.size === 1);
    h.runner.restart();
    await ended('r1');
    h.runner.onStep = () => ({ state: 'done', result: { ok: true } });
    await driver.settled('r1');
    await driver.resume('r1');
    await ended('r1');
    expect(h.runner.startedActions.map((action) => 'again' in action && action.again)).toEqual([
      false,
      true,
    ]);
  });

  test('a step waits for an offline runner, says so, and goes on when it is back', async () => {
    h.runner.online = false;
    await h.server('s1').start(runOf('r1', COMMAND));
    await until(async () => (await getRun('r1'))?.waitReason === 'runner');
    h.runner.online = true;
    await ended('r1');
    expect(await getRun('r1')).toMatchObject({ status: 'completed', waitReason: null });
  });

  test('a day without the runner fails the step, counted across restarts', async () => {
    h.runner.online = false;
    let time = Date.now();
    const before = h.server('s1', { now: () => time });
    await before.start(runOf('r1', COMMAND));
    await until(async () => (await getRun('r1'))?.waitReason === 'runner');
    await before.stop();
    time += 24 * 60 * 60_000;
    await h.server('s2', { now: () => time }).sweep();
    await ended('r1');
    expect((await getRun('r1'))?.error).toContain('24 hours');
    expect(h.runner.startedActions).toEqual([]);
  });
});

describe('structured output', () => {
  test('a wrong answer goes back to its agent, and later steps read the fields', async () => {
    agentsAnswer((prompt) => (prompt.startsWith('Is it') ? 'yes' : '{"verdict":"ok"}'));
    await h.server('s1').start(runOf('r1', STRUCTURED));
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.sent).toHaveLength(1);
    expect(h.runner.startedActions[0]).toMatchObject({ command: 'echo ok' });
  });

  test('two corrections at most, then the step fails with the problem', async () => {
    agentsAnswer(() => '{"other":1}');
    await h.server('s1').start(runOf('r1', STRUCTURED));
    await ended('r1');
    expect(h.runner.sent).toHaveLength(2);
    expect((await getRun('r1'))?.error).toContain('verdict');
    expect(h.runner.stopped).toEqual([]);
  });

  test('a restart between corrections sends none twice', async () => {
    agentsAnswer((prompt) => (prompt.startsWith('Is it') ? 'yes' : undefined));
    const before = h.server('s1');
    await before.start(runOf('r1', STRUCTURED));
    await until(() => h.runner.sent.length === 1);
    await before.stop();

    await h.server('s2').sweep();
    await Bun.sleep(30);
    expect(h.runner.sent).toHaveLength(1);
    await answer(h.runner.sent[0]!.threadId, '{"verdict":"ok"}');
    await ended('r1');
    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.created).toHaveLength(1);
  });
});
