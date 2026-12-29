import { expect, test } from 'bun:test';

/** `create_pr`: its options reach the provider, and its URL reaches later nodes. */
import { nullReporter, runPipeline } from '@funny/pipelines';

import type { ActionProvider, ActionResult, CreatePrOpts } from '../compiler/action-provider.js';
import { compileYamlPipeline } from '../compiler/yaml-compiler.js';
import { parseWorkflowYaml } from '../parse.js';

const URL = 'https://github.com/acme/repo/pull/7';

test('passes base and draft, and a later node reads the pull request URL', async () => {
  const parsed = parseWorkflowYaml(`
name: open-pr
nodes:
  - id: open
    create_pr: { title: 'T', base: develop, draft: true }
  - id: tell
    depends_on: [open]
    notify: { message: 'Opened {{open.output}}' }
`);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));

  const opened: CreatePrOpts[] = [];
  const messages: string[] = [];
  const ok: ActionResult = { ok: true, output: '' };
  const provider: ActionProvider = {
    spawnAgent: async () => ok,
    runCommand: async () => ok,
    gitCommit: async () => ok,
    gitPush: async () => ok,
    createPr: async (opts) => {
      opened.push(opts);
      return { ok: true, output: URL };
    },
    notify: async (opts) => {
      messages.push(opts.message);
      return ok;
    },
    setStatus: async () => ok,
    setStage: async () => ok,
    waitCi: async () => ok,
    merge: async () => ok,
    requestApproval: async () => ({ decision: 'approve' }),
  };
  await runPipeline(compileYamlPipeline(parsed.workflow), {
    provider,
    progress: nullReporter,
    cwd: '/repo',
    inputs: {},
    outputs: {},
  });

  expect(opened).toMatchObject([{ title: 'T', base: 'develop', draft: true }]);
  expect(messages).toEqual([`Opened ${URL}`]);
});
