import { describe, expect, test } from 'bun:test';

/**
 * A called workflow is part of its caller's run (openspec
 * `durable-workflow-runs`, D9): one journal, one cancellation.
 */
import {
  createMemoryConcurrencyGate,
  createMemoryJournal,
  nullReporter,
  runPipeline,
  type Journal,
  type PipelineDefinition,
} from '@funny/pipelines';

import type { ActionProvider, ActionResult, RunCommandOpts } from '../compiler/action-provider.js';
import { compileYamlPipeline, type YamlPipelineContext } from '../compiler/yaml-compiler.js';
import { parseWorkflowYaml } from '../parse.js';

type Flow = PipelineDefinition<YamlPipelineContext>;

function compile(yaml: string, subPipelines: Record<string, Flow> = {}): Flow {
  const parsed = parseWorkflowYaml(yaml);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return compileYamlPipeline(parsed.workflow, { subPipelines });
}

const CALLED = compile(`
name: called
nodes:
  - id: first
    run_command: { command: 'first {{tag}}' }
  - id: second
    depends_on: [first]
    run_command: { command: 'second {{tag}}' }
`);

const ok: ActionResult = { ok: true, output: '' };

/** A provider whose commands are recorded and answered by `run`. */
function commands(run: (opts: RunCommandOpts) => Promise<ActionResult> | ActionResult = () => ok) {
  const ran: string[] = [];
  const provider: ActionProvider = {
    spawnAgent: async () => ok,
    runCommand: async (opts) => {
      ran.push(opts.command);
      return run(opts);
    },
    gitCommit: async () => ok,
    gitPush: async () => ok,
    createPr: async () => ok,
    notify: async () => ok,
    setStatus: async () => ok,
    setStage: async () => ok,
    waitCi: async () => ok,
    merge: async () => ok,
    requestApproval: async () => ({ decision: 'approve' }),
  };
  return { ran, provider };
}

const journal = () => createMemoryJournal<YamlPipelineContext>();

function start(
  flow: Flow,
  provider: ActionProvider,
  shared: ReturnType<typeof journal> | undefined,
  signal?: AbortSignal,
) {
  const context: YamlPipelineContext = {
    provider,
    progress: nullReporter,
    cwd: '/repo',
    inputs: {},
    outputs: {},
  };
  // As a host's codec does: only inputs and outputs come back from the journal.
  const live: Journal<YamlPipelineContext> | undefined = shared && {
    record: shared.record,
    load: async (runId) =>
      (await shared.load(runId)).map((entry) => {
        if (!entry.output) return entry;
        const { inputs, outputs } = entry.output;
        return { ...entry, output: { ...context, inputs, outputs } };
      }),
  };
  context.nested = live && { journal: live };
  return runPipeline(flow, context, { journal: live, runId: 'run', signal, stopGraceMs: 50 });
}

/** A signal the host aborts from inside a command, as a restart or a cancel does. */
const interrupt = (at: string, controller: AbortController) => (opts: RunCommandOpts) => {
  if (opts.command !== at) return ok;
  controller.abort();
  return { ok: false, error: 'interrupted' };
};

describe('a called workflow with a journal', () => {
  const caller = compile(
    `
name: caller
nodes:
  - id: a
    pipeline: { name: called, inputs: { tag: a } }
  - id: b
    depends_on: [a]
    pipeline: { name: called, inputs: { tag: b } }
`,
    { called: CALLED },
  );

  test('a restart inside it repeats only what did not finish', async () => {
    const shared = journal();
    const controller = new AbortController();
    const before = commands(interrupt('second a', controller));
    await start(caller, before.provider, shared, controller.signal);
    expect(before.ran).toEqual(['first a', 'second a']);

    const after = commands();
    const result = await start(caller, after.provider, shared);
    expect(result.outcome).toBe('completed');
    expect(after.ran).toEqual(['second a', 'first b', 'second b']);
  });

  test('two nodes that call it keep their own executions', async () => {
    const shared = journal();
    await start(caller, commands().provider, shared);
    expect(shared.entries('run').map((e) => e.nodeId)).toEqual(['a', 'b']);
    for (const call of ['run/a/1', 'run/b/1']) {
      expect(shared.entries(call).map((e) => [e.nodeId, e.status])).toEqual([
        ['first', 'succeeded'],
        ['second', 'succeeded'],
      ]);
    }
  });

  test('a loop that calls it twice keeps the executions of each visit', async () => {
    const flow = compile(
      `
name: looping
nodes:
  - id: again
    pipeline: { name: called, inputs: { tag: '{{LOOP_ITERATION}}' } }
    loop: { until: 'LOOP_ITERATION = 2', max_iterations: 3 }
  - id: count
    depends_on: [again]
    run_command: { command: done }
`,
      { called: CALLED },
    );
    const shared = journal();
    const { ran, provider } = commands();
    await start(flow, provider, shared);
    expect(ran.slice(0, 4)).toEqual(['first 1', 'second 1', 'first 2', 'second 2']);
    expect(shared.entries('run/again/1')).toHaveLength(2);
    expect(shared.entries('run/again/2')).toHaveLength(2);
  });

  test('a retry of the node runs the whole workflow again; a resume goes on with that call', async () => {
    const flow = compile(
      `
name: retried
nodes:
  - id: call
    pipeline: { name: called, inputs: { tag: x } }
    retry: { max_attempts: 2 }
`,
      { called: CALLED },
    );
    const shared = journal();
    const controller = new AbortController();
    let seconds = 0;
    const before = commands((opts) => {
      if (opts.command !== 'second x') return ok;
      seconds += 1;
      if (seconds === 1) return { ok: false, error: 'boom' };
      return interrupt('second x', controller)(opts);
    });
    await start(flow, before.provider, shared, controller.signal);
    expect(before.ran).toEqual(['first x', 'second x', 'first x', 'second x']);

    const after = commands();
    expect((await start(flow, after.provider, shared)).outcome).toBe('completed');
    expect(after.ran).toEqual(['second x']);
  });

  test('its nodes wait for the slots of the shared gate', async () => {
    const limited = compile(`
name: limited
nodes:
  - id: only
    concurrency: { group: 'lane', limit: 1 }
    run_command: { command: work }
`);
    const flow = compile(
      `
name: two-lanes
nodes:
  - id: a
    pipeline: { name: limited }
  - id: b
    pipeline: { name: limited }
`,
      { limited },
    );
    let working = 0;
    let most = 0;
    const { provider } = commands(async () => {
      most = Math.max(most, ++working);
      await Bun.sleep(5);
      working -= 1;
      return ok;
    });
    const context: YamlPipelineContext = {
      provider,
      progress: nullReporter,
      cwd: '/repo',
      inputs: {},
      outputs: {},
      nested: { journal: journal(), gate: createMemoryConcurrencyGate() },
    };
    expect((await runPipeline(flow, context, { runId: 'run' })).outcome).toBe('completed');
    expect(most).toBe(1);
  });
});

describe('cancelling the caller', () => {
  for (const shared of [journal(), undefined]) {
    test(`stops the called workflow ${shared ? 'with' : 'without'} a journal`, async () => {
      const flow = compile(
        'name: caller\nnodes:\n  - id: a\n    pipeline: { name: called, inputs: { tag: a } }\n',
        { called: CALLED },
      );
      const controller = new AbortController();
      let aborted = false;
      const { ran, provider } = commands(async ({ execution }) => {
        execution!.signal.addEventListener('abort', () => (aborted = true));
        controller.abort();
        return ok;
      });
      const result = await start(flow, provider, shared, controller.signal);
      expect(result.outcome).toBe('cancelled');
      await Bun.sleep(5);
      expect(ran).toEqual(['first a']);
      expect(aborted).toBe(true);
    });
  }
});
