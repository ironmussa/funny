/**
 * Pure precedence resolution tests for `.funny/factory.yaml` (openspec
 * factory-definition-and-measurement, task 2.3): member > repository > default
 * for every definable key.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  FACTORY_DEFINABLE_FIELDS,
  type FactoryDefinition,
} from '@funny/shared/contracts/factory-definition';

import {
  FACTORY_SETTING_DEFAULTS,
  parseFactoryDefinitionYaml,
  parseOverriddenFields,
  resolveFactorySettings,
  type DefinableFactorySettings,
} from '../../../services/factory/definition/index.js';

const REPO_DEF: FactoryDefinition = {
  label: 'repo-label',
  flow: 'repo-flow',
  max_concurrent: 4,
  auto_merge: 'all',
  sensitive_paths: ['db/**'],
  size_gate_enabled: true,
  max_low_risk_lines: 600,
  size_ignored_paths: ['**/*.lock'],
  overlap_ignored_paths: ['**/*.po'],
  approval_adjust_max_lines: 40,
  stage_limits: { implement: 3 },
  step_overrides: { implement: { provider: 'claude', model: 'opus' } },
  stage_agents: { review: { provider: 'claude', model: 'sonnet' } },
  batch: { size: 3, wait_seconds: 30 },
  dependencies: 'wait',
  too_big: 'split',
  commit_spec_path: 'docs/specs',
  hold_paths_awaiting_approval: true,
  base_branch: 'develop',
  lane_label_prefix: 'track:',
  lane_branch_prefix: 'track/',
  lane_finish_branch: 'release',
};

const MEMBER_VALUES: DefinableFactorySettings = {
  label: 'member-label',
  flowName: 'member-flow',
  maxConcurrent: 7,
  autoMerge: 'low_risk',
  sensitivePaths: ['infra/**'],
  sizeGateEnabled: false,
  maxLowRiskLines: 150,
  sizeIgnoredPaths: ['**/*.md'],
  overlapIgnoredPaths: ['docs/**'],
  approvalAdjustMaxLines: 10,
  stageLimits: { implement: 1 },
  stepOverrides: { implement: { provider: 'codex', model: 'gpt-5' } },
  stageAgents: { review: { provider: 'claude', model: 'haiku' } },
  batch: { size: 2, waitSeconds: 15 },
  dependencies: 'stack',
  tooBig: 'ask',
  commitSpecPath: 'specs',
  holdPathsAwaitingApproval: false,
  baseBranch: 'staging',
  laneLabelPrefix: 'epic:',
  laneBranchPrefix: 'epic/',
  laneFinishBranch: 'qa',
};

describe('resolveFactorySettings', () => {
  test.each([...FACTORY_DEFINABLE_FIELDS])(
    'precedence for %s: default < repository < member',
    (field) => {
      // 1. Default when neither member override nor repo definition sets it.
      const fromDefault = resolveFactorySettings(MEMBER_VALUES, new Set(), null);
      expect(fromDefault.sources[field]).toBe('default');
      expect(fromDefault.settings[field]).toEqual(FACTORY_SETTING_DEFAULTS[field]);

      // 2. Repository wins over default when not overridden by member.
      const fromRepo = resolveFactorySettings(MEMBER_VALUES, new Set(), REPO_DEF);
      expect(fromRepo.sources[field]).toBe('repository');
      expect(fromRepo.settings[field]).not.toEqual(FACTORY_SETTING_DEFAULTS[field]);

      // 3. Member override wins over both repository and default.
      const fromMember = resolveFactorySettings(MEMBER_VALUES, new Set([field]), REPO_DEF);
      expect(fromMember.sources[field]).toBe('member');
      expect(fromMember.settings[field]).toEqual(MEMBER_VALUES[field]);
    },
  );

  test('parseOverriddenFields ignores unknown keys and invalid JSON', () => {
    expect([...parseOverriddenFields(JSON.stringify(['maxConcurrent', 'bogus']))]).toEqual([
      'maxConcurrent',
    ]);
    expect([...parseOverriddenFields('not-json')]).toEqual([]);
    expect([...parseOverriddenFields(null)]).toEqual([]);
  });

  test('parseFactoryDefinitionYaml parses YAML and validates strictly', () => {
    const ok = parseFactoryDefinitionYaml('max_concurrent: 4\nx-owner: team\n');
    expect(ok).toEqual({ ok: true, value: { max_concurrent: 4 } });

    const bad = parseFactoryDefinitionYaml('enabled: true\n');
    expect(bad.ok).toBe(false);
  });

  test('the example YAML in docs/guides/factory-definition.md passes schema validation', () => {
    const guidePath = join(import.meta.dir, '../../../../../../docs/guides/factory-definition.md');
    const markdown = readFileSync(guidePath, 'utf8');
    const match = /```yaml\n([\s\S]*?)```/.exec(markdown);
    expect(match).not.toBeNull();
    const parsed = parseFactoryDefinitionYaml(match![1]!);
    expect(parsed.ok).toBe(true);
  });
});
