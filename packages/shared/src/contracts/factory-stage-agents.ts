/**
 * The agent of the issue factory's own stages (openspec factory-stage-agents):
 * the read-only roles (triage, spec, review, comment triage, sentinel, finish
 * analysis) and the other agent threads the factory starts that are not
 * `spawn_agent` steps of its flow (lane sync and finish, flow setup). Each
 * stage is listed once here, with whether it runs read-only, so the server
 * validates a member's choice and the settings list every stage without
 * loading a flow.
 */

import { z } from 'zod';

import { READ_ONLY_PROVIDERS } from '../models.js';

/** The factory's own stages, in the order the settings show them. */
export const FACTORY_OWN_STAGES = [
  /** The flow's `triage` step: reads the issue and decides how the run goes. */
  { id: 'triage', readOnly: true },
  /** The flow's `spec` step: the spec writer that settles the decisions triage left open. */
  { id: 'spec', readOnly: true },
  /** The flow's `review` step: judges the pull request's head commit. */
  { id: 'review', readOnly: true },
  /** Triage of the comments on a run's pull request or a lane's finish pull request. */
  { id: 'comments', readOnly: true },
  /** The investigation of a base branch a factory merge turned red. */
  { id: 'sentinel', readOnly: true },
  /** Post-merge read-only LLM rubric grader (`.funny/scorers/<slug>/scorer.md`). */
  { id: 'scorer', readOnly: true },
  /** The agent that brings a lane's branch up to date with its base (`[Factory sync]`). */
  { id: 'lane_sync', readOnly: false },
  /** The agent that resolves a lane finish's conflicts (`[Factory finish]`). */
  { id: 'lane_finish', readOnly: false },
  /** The analysis of a lane's finish pull request (`[Factory finish analysis]`). */
  { id: 'lane_finish_analysis', readOnly: true },
  /** The guided flow setup (`[Factory Setup]`). */
  { id: 'flow_setup', readOnly: false },
] as const;

export type FactoryOwnStage = (typeof FACTORY_OWN_STAGES)[number]['id'];

// SAFETY: FACTORY_OWN_STAGES is a non-empty literal tuple, so its ids are a non-empty list of its ids.
const STAGE_IDS = FACTORY_OWN_STAGES.map((stage) => stage.id) as [
  FactoryOwnStage,
  ...FactoryOwnStage[],
];

export const factoryOwnStageSchema = z.enum(STAGE_IDS);

/** Whether `stage` runs read-only, so only on a provider held to reading. */
export function isReadOnlyStage(stage: FactoryOwnStage): boolean {
  return FACTORY_OWN_STAGES.some((entry) => entry.id === stage && entry.readOnly);
}

/** Whether `provider` can be held to reading (the runner refuses a read-only thread on any other). */
export function canRunReadOnly(provider: string): boolean {
  return READ_ONLY_PROVIDERS.some((readOnly) => readOnly === provider);
}

/** The effort levels a member may pick for an agent. */
export const factoryEffortLevelSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * What a member may choose for one agent of their factory: the provider, model
 * and effort, never a permission mode or tool lists. Strict, so a client
 * cannot slip one in.
 */
export const factoryAgentChoiceSchema = z
  .object({
    provider: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    effort: factoryEffortLevelSchema.optional(),
  })
  .strict();

export type FactoryAgentChoice = z.infer<typeof factoryAgentChoiceSchema>;

/** The member's choice per own stage; a stage without one resolves from the project's defaults. */
export const factoryStageAgentsSchema = z.partialRecord(
  factoryOwnStageSchema,
  factoryAgentChoiceSchema,
);

export type FactoryStageAgents = z.infer<typeof factoryStageAgentsSchema>;

/** Where a stage's resolved agent comes from. */
/** `flow`: the flow step's own options (triage, spec and review only). */
export type FactoryStageAgentSource = 'factory' | 'flow' | 'project' | 'default';

/** An own stage's agent as a launch would use it now, for the settings. */
export interface FactoryStageAgentView {
  stage: FactoryOwnStage;
  readOnly: boolean;
  provider: string;
  model: string;
  effort: string | null;
  /** Where the provider comes from. */
  source: FactoryStageAgentSource;
  /** Why the stage would not start (a read-only stage on a provider that cannot run read-only), or null. */
  problem: string | null;
}

/**
 * What a member may set for one agent step of their factory's flow: the
 * provider, model and effort, never the permission mode or tool lists (those
 * stay in the reviewed flow file). Strict, so a client cannot slip one in.
 */
export const factoryStepOverrideSchema = factoryAgentChoiceSchema;

/** Overrides by step id (`<node>`, `<node>.before_retry`): spaces around one are refused, not trimmed. */
export const factoryStepOverridesSchema = z
  .record(
    z
      .string()
      .max(128)
      .regex(/^\S(?:.*\S)?$/),
    factoryStepOverrideSchema,
  )
  .refine((overrides) => Object.keys(overrides).length <= 50, 'At most 50 step overrides');

export type FactoryStepOverride = z.infer<typeof factoryStepOverrideSchema>;
export type FactoryStepOverrides = z.infer<typeof factoryStepOverridesSchema>;
