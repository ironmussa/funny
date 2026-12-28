import { describe, expect, test } from 'bun:test';

import {
  buildWorkflowBundle,
  openWorkflowBundle,
  WORKFLOW_BUNDLE_LIMITS,
  workflowDigest,
  type BundledAgent,
} from '../bundle.js';
import { loadWorkflowCatalog } from '../catalog.js';
import { parseWorkflowYaml } from '../parse.js';

const agent = (name: string): BundledAgent => ({
  name,
  label: name,
  provider: 'claude',
  model: 'sonnet',
  permissionMode: 'autoEdit',
});

function catalogOf(...yamls: string[]) {
  return new Map(
    yamls.map((yaml) => {
      const parsed = parseWorkflowYaml(yaml);
      if (!parsed.ok) throw new Error(parsed.error.message);
      return [parsed.workflow.name, { workflow: parsed.workflow, yaml }];
    }),
  );
}

const calls = (name: string, ...called: string[]) =>
  `name: ${name}\nnodes:\n` +
  (called.length > 0
    ? called.map((c, i) => `  - { id: n${i}, pipeline: { name: ${c} } }\n`).join('')
    : '  - { id: a, notify: { message: hi } }\n');

describe('workflow bundle', () => {
  test('every built-in workflow travels and opens with the digest of its files', async () => {
    const { workflows } = await loadWorkflowCatalog();
    for (const name of workflows.keys()) {
      const built = buildWorkflowBundle(workflows, name, agent);
      if (!built.ok) throw new Error(built.error);
      const sent = JSON.parse(JSON.stringify(built.bundle));
      const opened = openWorkflowBundle(sent);
      if (!opened.ok) throw new Error(opened.error);
      expect(opened.opened.digest).toBe(workflowDigest(workflows, name));
      expect(opened.opened.workflow.name).toBe(name);
    }
  });

  test('holds only the workflows it reaches, a called one before its caller', () => {
    const catalog = catalogOf(
      calls('top', 'mid', 'leaf'),
      calls('mid', 'leaf'),
      calls('leaf'),
      calls('other'),
    );
    const built = buildWorkflowBundle(catalog, 'top', agent);
    if (!built.ok) throw new Error(built.error);
    expect(Object.keys(built.bundle.workflows).sort()).toEqual(['leaf', 'mid', 'top']);
    const opened = openWorkflowBundle(built.bundle);
    if (!opened.ok) throw new Error(opened.error);
    expect(opened.opened.ordered.map((w) => w.name)).toEqual(['leaf', 'mid', 'top']);
  });

  test('carries the agents of steps, fixers and reject hooks', () => {
    const catalog = catalogOf(`
name: w
nodes:
  - id: a
    spawn_agent: { agent: one, prompt: p }
    retry: { max_attempts: 2, before_retry: { agent: two, prompt: p } }
  - id: b
    approval: { message: ok?, on_reject: { agent: three, prompt: p } }
`);
    const built = buildWorkflowBundle(catalog, 'w', agent);
    expect(built.ok && Object.keys(built.bundle.agents)).toEqual(['one', 'two', 'three']);
    expect(buildWorkflowBundle(catalog, 'w', () => undefined)).toEqual({
      ok: false,
      error: 'Unknown agent "one" in "w"',
    });
  });

  test('a missing called workflow and a cycle are refused', () => {
    expect(buildWorkflowBundle(catalogOf(calls('top', 'gone')), 'top', agent)).toMatchObject({
      ok: false,
      error: expect.stringContaining('"gone"'),
    });
    const built = buildWorkflowBundle(catalogOf(calls('a', 'b'), calls('b', 'a')), 'a', agent);
    if (!built.ok) throw new Error(built.error);
    expect(openWorkflowBundle(built.bundle)).toEqual({
      ok: false,
      error: 'Workflows call each other in a cycle: a → b → a',
    });
  });

  test('a bundle over a limit is refused by both ends', () => {
    const names = Array.from({ length: WORKFLOW_BUNDLE_LIMITS.workflows }, (_, i) => `w${i}`);
    const many = catalogOf(calls('top', ...names), ...names.map((n) => calls(n)));
    expect(buildWorkflowBundle(many, 'top', agent)).toMatchObject({
      error: expect.stringContaining('51 workflows'),
    });

    const big = `${calls('big')}# ${'x'.repeat(WORKFLOW_BUNDLE_LIMITS.bytes)}`;
    const error = expect.stringContaining('larger than 1 MiB');
    expect(buildWorkflowBundle(catalogOf(big), 'big', agent)).toMatchObject({ error });
    expect(openWorkflowBundle({ name: 'big', workflows: { big }, agents: {} })).toMatchObject({
      error,
    });
  });

  test('a bundle whose files do not match their names is refused', () => {
    expect(
      openWorkflowBundle({ name: 'a', workflows: { a: calls('b') }, agents: {} }),
    ).toMatchObject({ ok: false });
    expect(
      openWorkflowBundle({ name: 'a', workflows: { a: 'nodes: 3' }, agents: {} }),
    ).toMatchObject({ ok: false });
  });
});
