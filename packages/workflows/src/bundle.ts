/**
 * A workflow bundle: everything a run of a workflow needs, taken from one
 * checkout, so a run stored with it does not change when the files do
 * (openspec durable-workflow-runs, D3).
 */

import { createHash } from 'node:crypto';

import { z } from 'zod';

import { formatParseError, parseWorkflowYaml } from './parse.js';
import type { ParsedWorkflow } from './schema.js';

/** What a checkout may hand over for one run. */
export const WORKFLOW_BUNDLE_LIMITS = { bytes: 1024 * 1024, workflows: 50 } as const;

/** A named agent's options, as a step runs with them. */
export const bundledAgentSchema = z.object({
  name: z.string(),
  label: z.string(),
  provider: z.string(),
  model: z.string(),
  permissionMode: z.string(),
  allowedTools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
});

export type BundledAgent = z.infer<typeof bundledAgentSchema>;

export const workflowBundleSchema = z.object({
  /** The workflow the run starts with. */
  name: z.string(),
  /** The YAML of that workflow and of every one it calls, by name. */
  workflows: z.record(z.string(), z.string()),
  /** The named agents their steps use, by name. */
  agents: z.record(z.string(), bundledAgentSchema),
});

export type WorkflowBundle = z.infer<typeof workflowBundleSchema>;

/** A workflow as a catalog or a bundle holds it. */
export interface WorkflowSourceFile {
  workflow: ParsedWorkflow;
  yaml: string;
}

export interface OpenedBundle {
  bundle: WorkflowBundle;
  workflow: ParsedWorkflow;
  /** Every workflow of the bundle, a called one before its callers. */
  ordered: ParsedWorkflow[];
  digest: string;
}

type BundleResult<T> = ({ ok: true } & T) | { ok: false; error: string };

/** The names of the workflows a workflow calls. */
export function calledWorkflows(workflow: ParsedWorkflow): string[] {
  return workflow.nodes.flatMap((node) => (node.pipeline ? [node.pipeline.name] : []));
}

/** The named agents a workflow's steps use, their fixers and reject hooks included. */
function namedAgents(workflow: ParsedWorkflow): string[] {
  return workflow.nodes.flatMap((node) => {
    const steps = [node.spawn_agent, node.retry?.before_retry, node.approval?.on_reject];
    return steps.flatMap((step) => (step?.agent ? [step.agent] : []));
  });
}

/** `name` and every workflow it reaches. */
function reachedFrom(
  workflows: ReadonlyMap<string, Pick<WorkflowSourceFile, 'workflow'>>,
  name: string,
): Set<string> {
  const reached = new Set<string>([name]);
  for (const reachedName of reached) {
    const entry = workflows.get(reachedName);
    for (const ref of entry ? calledWorkflows(entry.workflow) : []) reached.add(ref);
  }
  return reached;
}

/**
 * What a run of `name` would execute, as a digest: the file itself and every
 * workflow it calls, since a checkout may replace only one of those.
 */
export function workflowDigest(
  workflows: ReadonlyMap<string, WorkflowSourceFile>,
  name: string,
): string {
  const files = [...reachedFrom(workflows, name)]
    .sort()
    .map((file) => [file, workflows.get(file)?.yaml ?? null]);
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

/** The bundle of `name`, or why it cannot be one. */
export function buildWorkflowBundle(
  workflows: ReadonlyMap<string, WorkflowSourceFile>,
  name: string,
  findAgent: (name: string) => BundledAgent | undefined,
): BundleResult<{ bundle: WorkflowBundle }> {
  const bundle: WorkflowBundle = { name, workflows: {}, agents: {} };
  for (const reached of reachedFrom(workflows, name)) {
    const entry = workflows.get(reached);
    if (!entry) return { ok: false, error: `Workflow "${reached}" does not exist or is not valid` };
    bundle.workflows[reached] = entry.yaml;
    for (const agentName of namedAgents(entry.workflow)) {
      const agent = findAgent(agentName);
      if (!agent) return { ok: false, error: `Unknown agent "${agentName}" in "${reached}"` };
      // Only its options: a registry's agent holds more.
      bundle.agents[agentName] = bundledAgentSchema.parse(agent);
    }
  }
  const problem = limitProblem(bundle);
  return problem ? { ok: false, error: problem } : { ok: true, bundle };
}

/** Parses and checks a bundle a runner sent or the database holds. */
export function openWorkflowBundle(bundle: WorkflowBundle): BundleResult<{ opened: OpenedBundle }> {
  const problem = limitProblem(bundle);
  if (problem) return { ok: false, error: problem };

  const files = new Map<string, WorkflowSourceFile>();
  for (const [name, yaml] of Object.entries(bundle.workflows)) {
    const parsed = parseWorkflowYaml(yaml, name);
    if (!parsed.ok) return { ok: false, error: formatParseError(parsed.error) };
    if (parsed.workflow.name !== name) {
      return {
        ok: false,
        error: `Workflow "${name}" is named "${parsed.workflow.name}" in its file`,
      };
    }
    files.set(name, { workflow: parsed.workflow, yaml });
  }

  const missing = [...reachedFrom(files, bundle.name)].find((name) => !files.has(name));
  if (missing) return { ok: false, error: `Workflow "${missing}" is not in the bundle` };
  const order = callOrder(files, bundle.name);
  if (!order.ok) return order;
  return {
    ok: true,
    opened: {
      bundle,
      workflow: files.get(bundle.name)!.workflow,
      ordered: order.ordered,
      digest: workflowDigest(files, bundle.name),
    },
  };
}

function limitProblem(bundle: WorkflowBundle): string | undefined {
  const count = Object.keys(bundle.workflows).length;
  if (count > WORKFLOW_BUNDLE_LIMITS.workflows) {
    return `"${bundle.name}" reaches ${count} workflows; a run takes at most ${WORKFLOW_BUNDLE_LIMITS.workflows}`;
  }
  if (Buffer.byteLength(JSON.stringify(bundle)) > WORKFLOW_BUNDLE_LIMITS.bytes) {
    return `"${bundle.name}" and the workflows it calls are larger than 1 MiB`;
  }
  return undefined;
}

/** The workflows `name` reaches, a called one first; a workflow that calls itself has no such order. */
function callOrder(
  files: ReadonlyMap<string, WorkflowSourceFile>,
  name: string,
): BundleResult<{ ordered: ParsedWorkflow[] }> {
  const ordered: ParsedWorkflow[] = [];
  const state = new Map<string, 'open' | 'done'>();
  const cycleFrom = (current: string, path: string[]): string | undefined => {
    if (state.get(current) === 'done') return undefined;
    if (state.get(current) === 'open') return [...path, current].join(' → ');
    state.set(current, 'open');
    const { workflow } = files.get(current)!;
    for (const called of calledWorkflows(workflow)) {
      const cycle = cycleFrom(called, [...path, current]);
      if (cycle) return cycle;
    }
    state.set(current, 'done');
    ordered.push(workflow);
    return undefined;
  };
  const cycle = cycleFrom(name, []);
  if (cycle) return { ok: false, error: `Workflows call each other in a cycle: ${cycle}` };
  return { ok: true, ordered };
}
