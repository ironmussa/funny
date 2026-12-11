/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The agent options one factory agent step runs with (openspec
 * factory-flow-step-options, D1): one pure rule, used by runs and by Validate
 * flow alike.
 *
 * Precedence, per field: the factory's step override (provider / model / effort
 * only), the step's own options, the flow's `defaults:`, then the project's
 * defaults and the factory's (`DEFAULT_PROVIDER`, the provider's default model,
 * `autoEdit`). Every field that a thread keeps between messages (provider,
 * model, permission mode) is always explicit, so a later step never runs on
 * what an earlier step set.
 */

import type { EffortLevel, PermissionMode } from '@funny/shared';
import {
  canRunReadOnly,
  FACTORY_OWN_STAGES,
  isReadOnlyStage,
  type FactoryOwnStage,
  type FactoryStageAgentView,
  type FactoryStageAgents,
  type FactoryStageAgentSource,
} from '@funny/shared/contracts/factory';
import {
  DEFAULT_PROVIDER,
  getDefaultModel,
  MODEL_REGISTRY,
  providerModelProblem,
  READ_ONLY_PROVIDERS,
} from '@funny/shared/models';
import type { SpawnAgentDefaults, SpawnAgentOpts } from '@funny/workflows/compiler';
import { err, ok, type Result } from 'neverthrow';

/** What a member may set per step from the factory settings. */
export interface StepOverride {
  provider?: string;
  model?: string;
  effort?: EffortLevel;
}

/** Step overrides by step id (`<node>`, `<node>.before_retry`). */
export type StepOverrides = Record<string, StepOverride>;

/** The project's own agent defaults, as its row stores them. */
export interface ProjectAgentDefaults {
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
}

/** The options a step runs with, every field decided. */
export interface ResolvedStepOptions {
  stepId: string;
  provider: string;
  model: string;
  /** Null: the provider's own default effort. */
  effort: EffortLevel | null;
  permissionMode: PermissionMode;
  /** Null: no allow-list. */
  allowedTools: string[] | null;
  /** Null: no deny-list. */
  disallowedTools: string[] | null;
  thread: 'continue' | 'new';
}

/** A step's own options, as the compiler hands them to the provider. */
export type StepAgentOptions = Pick<
  SpawnAgentOpts,
  'provider' | 'model' | 'effort' | 'mode' | 'allowedTools' | 'disallowedTools' | 'thread'
>;

export interface ResolveStepOptionsInput {
  stepId: string;
  step: StepAgentOptions;
  flowDefaults?: SpawnAgentDefaults;
  overrides?: StepOverrides;
  project?: ProjectAgentDefaults;
}

const EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const PERMISSION_MODES: readonly PermissionMode[] = [
  'plan',
  'auto',
  'autoEdit',
  'confirmEdit',
  'ask',
];

/** The factory's own permission mode: edits without asking, as an unattended run needs. */
const FACTORY_PERMISSION_MODE: PermissionMode = 'autoEdit';

const effortOf = (value: string | null | undefined): EffortLevel | undefined =>
  EFFORTS.find((effort) => effort === value);

const firstDefined = <T>(...values: Array<T | null | undefined>): T | undefined =>
  values.find((value): value is T => value !== undefined && value !== null);

/** The provider's default model; a provider outside the registry has none here. */
function defaultModelOf(provider: string): string {
  const known = provider in MODEL_REGISTRY ? provider : DEFAULT_PROVIDER;
  return getDefaultModel(known);
}

/** One precedence level of an agent's provider / model / effort. */
export interface AgentChoiceLevel {
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
}

/** An agent with every field decided: what a factory thread is started with. */
export interface ResolvedAgent {
  provider: string;
  model: string;
  /** Null: the provider's own default effort. */
  effort: EffortLevel | null;
}

/**
 * The one rule for a factory agent's provider, model and effort (openspec
 * factory-stage-agents, D2): `levels` in precedence order, the project's
 * defaults after them, then the factory default provider. The model is the
 * first one, in that order, that runs on the resolved provider, so a level
 * that only changes the provider does not inherit a model of another
 * provider; with none, the provider's default model.
 */
function resolveAgentChoice(
  levels: readonly AgentChoiceLevel[],
  project?: ProjectAgentDefaults,
): ResolvedAgent {
  const all = [...levels, project ?? {}];
  const provider = firstDefined(...all.map((level) => level.provider)) ?? DEFAULT_PROVIDER;
  const model =
    all.find((level) => !!level.model && providerModelProblem(provider, level.model) === null)
      ?.model ?? defaultModelOf(provider);
  const effort = firstDefined(...all.map((level) => effortOf(level.effort))) ?? null;
  return { provider, model, effort };
}

/**
 * The step's options with every precedence level applied (see
 * `resolveAgentChoice` for the provider, model and effort).
 */
export function resolveStepOptions(input: ResolveStepOptionsInput): ResolvedStepOptions {
  const { stepId, step, flowDefaults: d, project } = input;
  const override = input.overrides?.[stepId] ?? {};

  const { provider, model, effort } = resolveAgentChoice(
    [override, step, { provider: d?.provider, model: d?.model, effort: d?.effort }],
    project,
  );
  const permissionMode =
    firstDefined(
      step.mode,
      PERMISSION_MODES.find((mode) => mode === d?.permissionMode),
    ) ?? FACTORY_PERMISSION_MODE;

  return {
    stepId,
    provider,
    model,
    effort,
    permissionMode,
    allowedTools: firstDefined(step.allowedTools, d?.allowedTools) ?? null,
    disallowedTools: firstDefined(step.disallowedTools, d?.disallowedTools) ?? null,
    thread: step.thread ?? 'continue',
  };
}

/** What a stage's agent is resolved from. */
export interface ResolveStageAgentInput {
  /** The member's choices per own stage (the factory's settings). */
  stageAgents?: FactoryStageAgents;
  /** The flow step's own options, for a stage that is a step of the flow (triage, spec, review). */
  flow?: AgentChoiceLevel;
  project?: ProjectAgentDefaults | null;
}

/** An own stage's agent, with where its provider comes from. */
export interface ResolvedStageAgent extends ResolvedAgent {
  stage: FactoryOwnStage;
  readOnly: boolean;
  source: FactoryStageAgentSource;
}

/** Why a stage's agent cannot start: a read-only stage on a provider that cannot run read-only. */
export interface StageAgentProblem {
  stage: FactoryOwnStage;
  provider: string;
  message: string;
}

/** What the settings call each stage in a reason (the client words its own labels). */
const STAGE_NAMES: Record<FactoryOwnStage, string> = {
  triage: 'Triage',
  spec: 'Spec',
  review: 'Review',
  comments: 'Pull request comment triage',
  sentinel: 'Sentinel',
  scorer: 'Scorer',
  lane_sync: 'Lane sync',
  lane_finish: 'Lane finish',
  lane_finish_analysis: 'Lane finish analysis',
  flow_setup: 'Flow setup',
};

const sourceOf = (
  choice: AgentChoiceLevel | undefined,
  input: ResolveStageAgentInput,
): FactoryStageAgentSource => {
  if (choice?.provider) return 'factory';
  if (input.flow?.provider) return 'flow';
  return input.project?.provider ? 'project' : 'default';
};

/** The levels of `stage` above the project's defaults, in precedence order. */
function stageLevels(stage: FactoryOwnStage, input: ResolveStageAgentInput): AgentChoiceLevel[] {
  const choice = input.stageAgents?.[stage];
  return [choice, input.flow].filter((level): level is AgentChoiceLevel => level !== undefined);
}

/**
 * The agent one of the factory's own stages starts with (openspec
 * factory-stage-agents, D2/D4): the member's choice for the stage, then the
 * flow step's own options (triage, spec, review), then the project's
 * defaults, then the factory default. A read-only stage that
 * resolves to a provider that cannot run read-only is an error, never another
 * provider: the caller starts no thread and records the reason.
 */
export function resolveStageAgent(
  stage: FactoryOwnStage,
  input: ResolveStageAgentInput,
): Result<ResolvedStageAgent, StageAgentProblem> {
  const choice = input.stageAgents?.[stage];
  const agent = resolveAgentChoice(stageLevels(stage, input), input.project ?? undefined);
  const readOnly = isReadOnlyStage(stage);
  const source = sourceOf(choice, input);
  if (readOnly && !canRunReadOnly(agent.provider)) {
    const from = {
      factory: 'chosen for it',
      flow: "the flow step's",
      project: "the project's default",
      default: 'the default',
    }[source];
    return err({
      stage,
      provider: agent.provider,
      message: `${STAGE_NAMES[stage]} runs read-only, which only ${READ_ONLY_PROVIDERS.join(' and ')} can be held to; its provider "${agent.provider}" (${from}) cannot. Choose one for it in Settings > Factory > Agents.`,
    });
  }
  return ok({ ...agent, stage, readOnly, source });
}

/** What every stage is resolved from: the factory's choices, the flow's steps, the project. */
interface StageAgentsInput {
  stageAgents?: FactoryStageAgents;
  /** The options of the flow's `triage`, `spec` and `review` steps, when the flow is known. */
  flowSteps?: Partial<Record<FactoryOwnStage, AgentChoiceLevel>>;
  project?: ProjectAgentDefaults | null;
}

const stageInput = (stage: FactoryOwnStage, input: StageAgentsInput): ResolveStageAgentInput => ({
  stageAgents: input.stageAgents,
  flow: input.flowSteps?.[stage],
  project: input.project,
});

/** Every own stage's agent as a launch would resolve it now, with its problem (the settings' list). */
export function stageAgentViews(input: StageAgentsInput): FactoryStageAgentView[] {
  return FACTORY_OWN_STAGES.map(({ id, readOnly }): FactoryStageAgentView => {
    const one = stageInput(id, input);
    const resolved = resolveStageAgent(id, one);
    if (resolved.isOk()) {
      const { provider, model, effort, source } = resolved.value;
      return { stage: id, readOnly, provider, model, effort, source, problem: null };
    }
    const agent = resolveAgentChoice(stageLevels(id, one), input.project ?? undefined);
    return {
      stage: id,
      readOnly,
      ...agent,
      source: sourceOf(input.stageAgents?.[id], one),
      problem: resolved.error.message,
    };
  });
}

/** The own stages that would not start, as flow problems (`step` is the stage id). */
export function stageAgentProblems(input: StageAgentsInput) {
  return FACTORY_OWN_STAGES.flatMap(({ id }) => {
    const resolved = resolveStageAgent(id, stageInput(id, input));
    return resolved.isErr()
      ? [{ step: id, field: 'provider', message: resolved.error.message }]
      : [];
  });
}
