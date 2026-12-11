/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * The agent a factory stage starts with now (openspec factory-stage-agents):
 * the factory's current choices over the project's current defaults, read at
 * every launch, and every stage's agent for the settings.
 */
import type {
  FactoryOwnStage,
  FactoryStageAgents,
  FactoryStageAgentView,
} from '@funny/shared/contracts/factory';
import { and, eq } from 'drizzle-orm';
import type { Result } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factorySettings, projects } from '../../../db/schema.js';
import {
  resolveStageAgent,
  stageAgentViews,
  type AgentChoiceLevel,
  type ProjectAgentDefaults,
  type ResolvedAgent,
  type ResolvedStageAgent,
  type StageAgentProblem,
} from '../flow/index.js';
import { getWatchedFactory, type WatchedFactory } from './factory-settings.js';
import { parseStageAgents } from './factory-stage-agent-rules.js';

/** What a stage's agent is resolved from: the factory's project and its choices. */
type StageAgentOwner = Pick<WatchedFactory, 'id' | 'projectId' | 'stageAgents'>;

/**
 * The agent `stage` of `factory` starts with now (openspec factory-stage-agents,
 * D3): the factory's current choices (a save applies to the next launch) over
 * the project's current defaults. An error is a stage that must not start.
 */
async function resolveFactoryStageAgent(
  factory: StageAgentOwner,
  stage: FactoryOwnStage,
  flow?: AgentChoiceLevel,
): Promise<Result<ResolvedStageAgent, StageAgentProblem>> {
  const current = (await getWatchedFactory(factory.id)) ?? factory;
  const project = await projectAgentDefaults(factory.projectId);
  return resolveStageAgent(stage, { stageAgents: current.stageAgents, flow, project });
}

/**
 * `resolveFactoryStageAgent` as a launch takes it: the agent's provider,
 * model and effort, or the reason (naming the stage and the setting) the
 * stage must not start.
 */
export async function factoryStageAgent(
  factory: StageAgentOwner,
  stage: FactoryOwnStage,
  flow?: AgentChoiceLevel,
): Promise<Result<ResolvedAgent, string>> {
  const resolved = await resolveFactoryStageAgent(factory, stage, flow);
  return resolved
    .map(({ provider, model, effort }) => ({ provider, model, effort }))
    .mapErr((problem) => problem.message);
}

/** `view` with each own stage's agent as a launch would use it now (the settings' list). */
export async function withStageAgentViews<
  T extends { projectId: string; stageAgents: FactoryStageAgents },
>(view: T): Promise<T & { stageAgentViews: FactoryStageAgentView[] }> {
  const project = await projectAgentDefaults(view.projectId);
  return { ...view, stageAgentViews: stageAgentViews({ stageAgents: view.stageAgents, project }) };
}

/**
 * The agent `stage` starts with for `userId`'s factory on `projectId`, with or
 * without a stored factory (the guided flow setup runs before one is saved).
 */
export async function memberStageAgent(
  userId: string,
  projectId: string,
  stage: FactoryOwnStage,
): Promise<Result<ResolvedAgent, string>> {
  const [row] = await db
    .select({ stageAgents: factorySettings.stageAgents })
    .from(factorySettings)
    .where(and(eq(factorySettings.projectId, projectId), eq(factorySettings.userId, userId)));
  const project = await projectAgentDefaults(projectId);
  return resolveStageAgent(stage, {
    stageAgents: parseStageAgents(row?.stageAgents ?? null),
    project,
  })
    .map(({ provider, model, effort }) => ({ provider, model, effort }))
    .mapErr((problem) => problem.message);
}

/**
 * The project's agent defaults, under a flow's own (`resolveStepOptions`): what
 * a thread the factory starts without options would get from the runtime.
 */
export async function projectAgentDefaults(projectId: string): Promise<ProjectAgentDefaults> {
  const [row] = await db
    .select({
      provider: projects.defaultProvider,
      model: projects.defaultModel,
      effort: projects.defaultEffort,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  return row ?? {};
}
