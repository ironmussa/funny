/**
 * The agent of the factory's own stages (openspec factory-stage-agents, task
 * 2.2): the member's choice → the flow step's own options → the project's
 * defaults → the factory default, and a read-only stage is never started on a
 * provider that cannot run read-only, nor moved to another one.
 */

import { describe, expect, test } from 'bun:test';

import { FACTORY_OWN_STAGES, factoryStageAgentsSchema } from '@funny/shared/contracts/factory';
import { getDefaultModel } from '@funny/shared/models';

import {
  resolveStageAgent,
  stageAgentProblems,
  stageAgentViews,
} from '../../../services/factory/flow/factory-step-options.js';

const CLAUDE_PROJECT = { provider: 'claude', model: 'sonnet', effort: 'high' };
const ANTIGRAVITY_PROJECT = { provider: 'antigravity', model: null, effort: null };

describe('resolveStageAgent', () => {
  test("the member's choice comes before the flow's and the project's", () => {
    const resolved = resolveStageAgent('comments', {
      stageAgents: { comments: { provider: 'codex', model: 'gpt-5.6-sol', effort: 'low' } },
      project: CLAUDE_PROJECT,
    })._unsafeUnwrap();
    expect(resolved).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.6-sol',
      effort: 'low',
      source: 'factory',
      readOnly: true,
    });
  });

  test("without a choice, the project's defaults are named explicitly", () => {
    const resolved = resolveStageAgent('sentinel', { project: CLAUDE_PROJECT })._unsafeUnwrap();
    expect(resolved).toMatchObject({
      provider: 'claude',
      model: 'sonnet',
      effort: 'high',
      source: 'project',
    });
  });

  test("the flow step's options come before the project's", () => {
    const resolved = resolveStageAgent('review', {
      flow: { provider: 'codex' },
      project: CLAUDE_PROJECT,
    })._unsafeUnwrap();
    expect(resolved).toMatchObject({ provider: 'codex', source: 'flow' });
  });

  test("a choice of provider alone does not inherit another provider's model", () => {
    const resolved = resolveStageAgent('lane_sync', {
      stageAgents: { lane_sync: { provider: 'codex' } },
      project: CLAUDE_PROJECT,
    })._unsafeUnwrap();
    expect(resolved.model).toBe(getDefaultModel('codex'));
  });

  test('nothing set anywhere: the factory default provider', () => {
    const resolved = resolveStageAgent('lane_finish', {})._unsafeUnwrap();
    expect(resolved).toMatchObject({ provider: 'claude', source: 'default' });
  });

  test("a read-only stage on the project's Antigravity is refused, never moved to another provider", () => {
    const resolved = resolveStageAgent('comments', { project: ANTIGRAVITY_PROJECT });
    expect(resolved.isErr()).toBe(true);
    const problem = resolved._unsafeUnwrapErr();
    expect(problem.provider).toBe('antigravity');
    expect(problem.message).toContain('read-only');
    expect(problem.message).toContain("the project's default");
    expect(problem.message).toContain('Settings > Factory');
  });

  test('a writing stage may run on any provider', () => {
    const resolved = resolveStageAgent('lane_sync', { project: ANTIGRAVITY_PROJECT });
    expect(resolved._unsafeUnwrap().provider).toBe('antigravity');
  });

  test("a member's choice of a read-only provider fixes the project's default", () => {
    const resolved = resolveStageAgent('comments', {
      stageAgents: { comments: { provider: 'claude' } },
      project: ANTIGRAVITY_PROJECT,
    });
    expect(resolved._unsafeUnwrap().provider).toBe('claude');
  });
});

describe('every stage at once', () => {
  test('the views list every stage, with the problem of each read-only one', () => {
    const views = stageAgentViews({ project: ANTIGRAVITY_PROJECT });
    expect(views.map((view) => view.stage)).toEqual(FACTORY_OWN_STAGES.map((stage) => stage.id));
    const refused = views.filter((view) => view.problem !== null).map((view) => view.stage);
    expect(refused).toEqual(
      FACTORY_OWN_STAGES.filter((stage) => stage.readOnly).map((stage) => stage.id),
    );
    expect(views.find((view) => view.stage === 'comments')).toMatchObject({
      provider: 'antigravity',
      source: 'project',
    });
  });

  test('the problems name each read-only stage that would not start', () => {
    const problems = stageAgentProblems({
      stageAgents: { sentinel: { provider: 'codex' } },
      project: ANTIGRAVITY_PROJECT,
    });
    expect(problems.map((problem) => problem.step)).toEqual([
      'triage',
      'spec',
      'review',
      'comments',
      'scorer',
      'lane_finish_analysis',
    ]);
  });

  test('no problem on a project whose default can run read-only', () => {
    expect(stageAgentProblems({ project: CLAUDE_PROJECT })).toEqual([]);
  });
});

describe('the stage agents setting', () => {
  test('refuses a stage the factory does not have and a permission mode', () => {
    expect(factoryStageAgentsSchema.safeParse({ deploy: { provider: 'claude' } }).success).toBe(
      false,
    );
    expect(
      factoryStageAgentsSchema.safeParse({ comments: { permissionMode: 'autoEdit' } }).success,
    ).toBe(false);
    expect(factoryStageAgentsSchema.safeParse({ comments: { provider: 'claude' } }).success).toBe(
      true,
    );
  });
});
