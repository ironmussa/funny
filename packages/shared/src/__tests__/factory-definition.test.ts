/**
 * `.funny/factory.yaml` contract validation tests (openspec
 * factory-definition-and-measurement, task 2.1).
 */
import { describe, expect, test } from 'bun:test';

import { validateFactoryDefinition } from '../contracts/factory-definition.js';

describe('validateFactoryDefinition', () => {
  test('accepts a valid definition with team-wide defaults', () => {
    const result = validateFactoryDefinition({
      label: 'bot-ready',
      flow: 'issue-to-merge',
      max_concurrent: 4,
      auto_merge: 'all',
      sensitive_paths: ['db/migrations/**'],
      size_gate_enabled: true,
      max_low_risk_lines: 500,
      size_ignored_paths: ['**/*.snap'],
      approval_adjust_max_lines: 50,
      stage_limits: { implement: 3 },
      batch: { size: 3, wait_seconds: 30 },
      dependencies: 'wait',
      too_big: 'split',
      commit_spec_path: 'docs/specs',
      hold_paths_awaiting_approval: true,
      base_branch: 'main',
      lane_label_prefix: 'track:',
      lane_branch_prefix: 'track/',
      lane_finish_branch: 'release',
      stage_agents: {
        review: { provider: 'claude', model: 'sonnet', effort: 'high' },
      },
      step_overrides: {
        implement: { provider: 'claude', model: 'opus' },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.max_concurrent).toBe(4);
      expect(result.value.flow).toBe('issue-to-merge');
      expect(result.value.batch).toEqual({ size: 3, wait_seconds: 30 });
    }
  });

  test('ignores top-level x- extension keys', () => {
    const result = validateFactoryDefinition({
      max_concurrent: 3,
      'x-team': 'platform',
      'x-meta': { owner: 'ops' },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({ max_concurrent: 3 });
    }
  });

  test('refuses unknown keys that do not start with x-', () => {
    const result = validateFactoryDefinition({
      max_concurrent: 3,
      mystery_key: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes('mystery_key'))).toBe(true);
    }
  });

  test('refuses member-only keys such as enabled, mode, and pr_comments', () => {
    for (const key of ['enabled', 'mode', 'pr_comments', 'pr_comment_bots', 'usage_hold_percent']) {
      const result = validateFactoryDefinition({ [key]: true });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors[0]).toContain(key);
        expect(result.errors[0]).toContain('member-only');
      }
    }
  });

  test('accepts stages.<step>.secrets and stages.<step>.network.allow for writable steps', () => {
    const result = validateFactoryDefinition({
      stages: {
        implement: {
          secrets: ['NPM_TOKEN'],
          network: { allow: ['github.com', 'registry.npmjs.org'] },
        },
        address: {
          secrets: [],
          network: { allow: [] },
        },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.stages?.implement?.secrets).toEqual(['NPM_TOKEN']);
      expect(result.value.stages?.implement?.network?.allow).toEqual([
        'github.com',
        'registry.npmjs.org',
      ]);
      expect(result.value.stages?.address?.secrets).toEqual([]);
    }
  });

  test('refuses stages.review.secrets and stages.triage.network on read-only stages', () => {
    const rev = validateFactoryDefinition({
      stages: { review: { secrets: ['NPM_TOKEN'] } },
    });
    expect(rev.ok).toBe(false);
    if (!rev.ok) {
      expect(rev.errors[0]).toContain('review');
      expect(rev.errors[0]).toContain('secrets');
    }

    const tri = validateFactoryDefinition({
      stages: { triage: { network: { allow: ['github.com'] } } },
    });
    expect(tri.ok).toBe(false);
    if (!tri.ok) {
      expect(tri.errors[0]).toContain('triage');
      expect(tri.errors[0]).toContain('network');
    }
  });
});
