import { beforeEach, expect, mock, test } from 'bun:test';

import type { UtilityModelSetting } from '@funny/shared/contracts/profile';
import { renderHook } from '@testing-library/react';

const state: {
  classifier: boolean;
  providers: string[] | null;
  hasRunner: boolean;
  utilityModel: UtilityModelSetting | null;
} = { classifier: false, providers: null, hasRunner: true, utilityModel: null };
mock.module('@/data/hooks', () => ({
  useDataQuery: () => ({ data: { available: state.classifier } }),
}));
mock.module('@/data/runner/hooks', () => ({
  useRunnerProviders: () => ({ availableProviders: state.providers, hasRunner: state.hasRunner }),
}));
mock.module('@/data/profile/hooks', () => ({
  useProfile: () => ({ utilityModel: state.utilityModel }),
}));

const { useAutoModelAvailable } = await import('@/data/model-router/hooks');
const offered = () => renderHook(() => useAutoModelAvailable()).result.current;

beforeEach(() => {
  Object.assign(state, {
    classifier: false,
    providers: ['claude', 'codex'],
    hasRunner: true,
    utilityModel: null,
  });
});

test('Claude on the runner is enough to offer Auto', () => {
  expect(offered()).toBe(true);
  state.providers = ['codex'];
  expect(offered()).toBe(false);
});

test('a runner that has not said what it has is offered Auto, like every other model', () => {
  // Regression: the picker of a runner just connected had every model but Auto.
  state.providers = null;
  expect(offered()).toBe(true);
  state.hasRunner = false;
  expect(offered()).toBe(false);
});

test('the server’s own classifier serves a runner without Claude', () => {
  Object.assign(state, { providers: ['codex'], classifier: true });
  expect(offered()).toBe(true);
});

test('the user’s utility model counts when it can judge', () => {
  state.providers = ['codex'];
  state.utilityModel = { provider: 'ollama', model: 'qwen3' };
  expect(offered()).toBe(true);
  state.utilityModel = { provider: 'codex', model: 'gpt-5.6-luna' };
  expect(offered()).toBe(false);
});
