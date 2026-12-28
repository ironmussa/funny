import { describe, expect, test } from 'bun:test';

/**
 * A declared gate's answer as its step's output (openspec
 * factory-definition-and-measurement, task 4.6): later conditions read it, a
 * rejection goes on only to a step conditioned on it, which gets the member's
 * comment, and a rejection no step handles ends the run.
 */
import { nullReporter, runPipeline } from '@funny/pipelines';

import type {
  ActionProvider,
  ActionResult,
  ApprovalDecision,
  RequestApprovalOpts,
  SpawnAgentOpts,
} from '../compiler/action-provider.js';
import { compileYamlPipeline, type YamlPipelineContext } from '../compiler/yaml-compiler.js';
import { parseWorkflowYaml } from '../parse.js';

const ok: ActionResult = { ok: true, output: '' };

function provider(answer: ApprovalDecision) {
  const spawns: SpawnAgentOpts[] = [];
  const asked: RequestApprovalOpts[] = [];
  const routedAnswers: boolean[] = [];
  const p: ActionProvider = {
    spawnAgent: async (opts) => {
      spawns.push(opts);
      return ok;
    },
    runCommand: async () => ok,
    gitCommit: async () => ok,
    gitPush: async () => ok,
    createPr: async () => ok,
    notify: async () => ok,
    setStatus: async () => ok,
    setStage: async () => ok,
    waitCi: async () => ok,
    merge: async () => ok,
    requestApproval: async (opts) => {
      asked.push(opts);
      if (answer.decision === 'reject' && opts.rejectionRouted) {
        routedAnswers.push(await opts.rejectionRouted(answer.reason));
      }
      return answer;
    },
  };
  return { p, spawns, asked, routedAnswers };
}

function run(yaml: string, p: ActionProvider) {
  const parsed = parseWorkflowYaml(yaml);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  const ctx: YamlPipelineContext = {
    provider: p,
    progress: nullReporter,
    cwd: '/r',
    inputs: {},
    outputs: {},
  };
  return runPipeline(compileYamlPipeline(parsed.workflow), ctx);
}

const ROUTED = `
name: gated
nodes:
  - id: implement
    spawn_agent: { prompt: 'implement' }
  - id: confirm-schema
    depends_on: [implement]
    approval: { message: 'Approve the migration?' }
  - id: fix
    depends_on: [confirm-schema]
    when: "\`confirm-schema\`.json.answer = 'rejected'"
    spawn_agent: { prompt: 'fix it' }
  - id: ship
    depends_on: [confirm-schema]
    when: "\`confirm-schema\`.json.answer = 'approved'"
    spawn_agent: { prompt: 'ship' }
`;

const UNROUTED = `
name: gated
nodes:
  - id: implement
    spawn_agent: { prompt: 'implement' }
  - id: confirm
    depends_on: [implement]
    approval: { message: 'Go on?' }
  - id: ship
    depends_on: [confirm]
    when: "confirm.json.answer = 'approved'"
    spawn_agent: { prompt: 'ship' }
`;

describe('compiler: declared gates', () => {
  test('an approval is the step’s output, and the step conditioned on it runs', async () => {
    const { p, spawns, asked } = provider({ decision: 'approve', comment: 'fine' });
    const result = await run(ROUTED, p);
    expect(result.outcome).toBe('completed');
    expect(result.ctx.outputs['confirm-schema']).toEqual({
      output: 'approved',
      json: { answer: 'approved', comment: 'fine' },
    });
    expect(spawns.map((s) => s.stepId)).toEqual(['implement', 'ship']);
    expect(asked[0]).toMatchObject({ gateId: 'confirm-schema', visit: 1 });
    expect(spawns[1].memberRequests).toBeUndefined();
  });

  test('a rejection goes to the step conditioned on it, with the member’s comment', async () => {
    const { p, spawns, routedAnswers } = provider({
      decision: 'reject',
      reason: 'Keep the old column',
    });
    const result = await run(ROUTED, p);
    expect(result.outcome).toBe('completed');
    expect(routedAnswers).toEqual([true]);
    expect(result.ctx.outputs['confirm-schema']?.json).toEqual({
      answer: 'rejected',
      comment: 'Keep the old column',
    });
    expect(spawns.map((s) => s.stepId)).toEqual(['implement', 'fix']);
    expect(spawns[1].memberRequests).toEqual([
      { gateId: 'confirm-schema', text: 'Keep the old column' },
    ]);
  });

  test('a rejection no step is conditioned on ends the run', async () => {
    const { p, spawns, routedAnswers } = provider({ decision: 'reject', reason: 'No' });
    const result = await run(UNROUTED, p);
    expect(result.outcome).toBe('failed');
    expect(result.error).toContain('Approval gate "confirm" rejected: No');
    expect(routedAnswers).toEqual([false]);
    expect(spawns.map((s) => s.stepId)).toEqual(['implement']);
  });

  test('the on_reject agent works first, with the reason, and the rejection goes on as usual', async () => {
    const { p, spawns } = provider({ decision: 'reject', reason: 'Wrong name' });
    const yaml = UNROUTED.replace(
      "{ message: 'Go on?' }",
      "{ message: 'Go on?', on_reject: { prompt: 'Undo: {{REJECTION_REASON}}' } }",
    );
    const result = await run(yaml, p);
    expect(result.error).toContain('rejected: Wrong name');
    expect(spawns.map((s) => s.stepId)).toEqual(['implement', 'confirm.on_reject']);
    expect(spawns[1]).toMatchObject({
      prompt: 'Undo: Wrong name',
      memberRequests: [{ gateId: 'confirm', text: 'Wrong name' }],
      repairs: { nodeId: 'confirm' },
    });
    expect(spawns[1]!.execution).toBeUndefined();
  });
});
