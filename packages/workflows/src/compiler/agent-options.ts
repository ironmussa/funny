/**
 * What a workflow's `spawn_agent` step runs with: the step's own options, then
 * its named agent's, then the flow's `defaults:`. A limit the flow declares is
 * held or the step fails; it is never swapped for a wider one.
 */
import type { AgentDefinition, PermissionMode } from '@funny/shared';

import type { ParsedWorkflow } from '../schema.js';
import type { SpawnAgentOpts } from './action-provider.js';

interface StepAgentOptions {
  provider: string;
  model: string;
  effort: string | undefined;
  permissionMode: PermissionMode;
  allowedTools: string[] | undefined;
  disallowedTools: string[] | undefined;
}

/** The options of a step, or why it cannot run with what it declares. */
type StepAgentResolution = { ok: true; options: StepAgentOptions } | { ok: false; error: string };

/** Every mode, and whether an agent in it can work with nobody to answer it. */
const RUNS_UNATTENDED: Record<PermissionMode, boolean> = {
  plan: true,
  auto: true,
  autoEdit: true,
  confirmEdit: false,
  ask: false,
};

function isPermissionMode(mode: string): mode is PermissionMode {
  return Object.hasOwn(RUNS_UNATTENDED, mode);
}

/** Why a step cannot run in `mode`: unknown, or nobody watches the step's thread to answer. */
function modeProblem(mode: string): string {
  return isPermissionMode(mode)
    ? `permission_mode "${mode}" waits for a person to approve, and a workflow step runs unattended: use plan, auto or autoEdit`
    : `Unknown permission_mode "${mode}"`;
}

function firstOf<T>(...values: Array<T | undefined>): T | undefined {
  return values.find((value) => value !== undefined);
}

/** Every list that denies something counts: a step cannot give back what its agent or its flow denies. */
function joinDenied(...lists: Array<string[] | undefined>): string[] | undefined {
  const denied = lists.flatMap((list) => list ?? []);
  return denied.length > 0 ? [...new Set(denied)] : undefined;
}

export function stepAgentOptions(
  opts: Pick<
    SpawnAgentOpts,
    | 'agent'
    | 'defaults'
    | 'provider'
    | 'model'
    | 'effort'
    | 'mode'
    | 'allowedTools'
    | 'disallowedTools'
  >,
): StepAgentResolution {
  // The nearest declaration of a field counts: the step's, its agent's, the flow's.
  const agent: Partial<AgentDefinition> = opts.agent ?? {};
  const defaults: NonNullable<SpawnAgentOpts['defaults']> = opts.defaults ?? {};
  const mode = firstOf(opts.mode, agent.permissionMode, defaults.permissionMode) ?? 'autoEdit';
  if (!isPermissionMode(mode) || !RUNS_UNATTENDED[mode]) {
    return { ok: false, error: modeProblem(mode) };
  }
  const options = {
    provider: firstOf(opts.provider, agent.provider, defaults.provider) ?? 'claude',
    model: firstOf(opts.model, agent.model, defaults.model) ?? 'sonnet',
    effort: firstOf(opts.effort, defaults.effort),
    permissionMode: mode,
    allowedTools: firstOf(opts.allowedTools, agent.allowedTools, defaults.allowedTools),
    disallowedTools: joinDenied(
      opts.disallowedTools,
      agent.disallowedTools,
      defaults.disallowedTools,
    ),
  };
  return { ok: true, options };
}

/** The steps of a flow whose declared mode this runner refuses, for the editor. */
export function unattendedModeIssues(
  workflow: ParsedWorkflow,
): Array<{ path: string; message: string }> {
  return workflow.nodes.flatMap((node, index) => {
    if (!node.spawn_agent) return [];
    const own = node.spawn_agent.permission_mode;
    // A named agent's own mode wins over the flow's default; it is read at the run.
    const inherited = node.spawn_agent.agent ? undefined : workflow.defaults?.permission_mode;
    const mode = own ?? inherited;
    if (!mode || (isPermissionMode(mode) && RUNS_UNATTENDED[mode])) return [];
    return [{ path: `nodes.${index}.spawn_agent.permission_mode`, message: modeProblem(mode) }];
  });
}
