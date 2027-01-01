import { describe, test, expect } from 'bun:test';

import type { ModelGroup } from '@/hooks/use-acp-prompt-models';
import {
  applyRunnerProviderGroups,
  applySandboxModelGroups,
  type RunnerProviderState,
} from '@/hooks/use-runner-provider-groups';
import type { AdvertisedProvider } from '@/lib/api/system';

const group = (provider: string): ModelGroup => ({
  provider,
  providerLabel: provider,
  models: [{ value: `${provider}:m1`, label: 'm1' }],
});

const BASE = [group('claude'), group('codex'), group('cursor')];

const state = (over: Partial<RunnerProviderState> = {}): RunnerProviderState => ({
  providers: [],
  activeBuiltins: null,
  availableProviders: null,
  hasRunner: true,
  ...over,
});

const byProvider = (groups: ModelGroup[]) => new Map(groups.map((g) => [g.provider, g]));

describe('applyRunnerProviderGroups: models the Claude Code is too old for', () => {
  const claude: ModelGroup = {
    provider: 'claude',
    providerLabel: 'Claude',
    models: [
      { value: 'claude:opus-5.5', label: 'Opus 5.5' },
      { value: 'claude:haiku', label: 'Haiku' },
    ],
  };
  const codex: ModelGroup = {
    provider: 'codex',
    providerLabel: 'Codex',
    models: [{ value: 'codex:opus-5.5', label: 'same key, other provider' }],
  };

  test('a model the runner cannot run is left out of the Claude group only', () => {
    const out = byProvider(
      applyRunnerProviderGroups(
        [claude, codex],
        state({ unavailableModels: [{ model: 'opus-5.5', needs: '2.1.280' }] }),
      ),
    );
    expect(out.get('claude')?.models.map((m) => m.value)).toEqual(['claude:haiku']);
    expect(out.get('codex')?.models).toHaveLength(1);
  });

  test('unknown or empty leaves every model', () => {
    for (const unavailableModels of [null, undefined, []]) {
      const out = applyRunnerProviderGroups([claude], state({ unavailableModels }));
      expect(out[0].models).toHaveLength(2);
    }
  });
});

describe('applyRunnerProviderGroups (model-picker-availability §4)', () => {
  test('no runner → every group greyed with no-runner (incl. claude)', () => {
    const out = applyRunnerProviderGroups(BASE, state({ hasRunner: false }));
    expect(out).toHaveLength(3);
    for (const g of out) {
      expect(g.disabled).toBe(true);
      expect(g.disabledReason).toBe('no-runner');
      expect(g.models.every((m) => m.disabled)).toBe(true);
    }
  });

  test('runner online, availability unknown (null) → no gating (no regression)', () => {
    const out = applyRunnerProviderGroups(
      BASE,
      state({ hasRunner: true, availableProviders: null }),
    );
    expect(out.every((g) => !g.disabled)).toBe(true);
  });

  test('active ∩ available enabled; active − available greyed not-installed', () => {
    const out = byProvider(
      applyRunnerProviderGroups(BASE, state({ availableProviders: ['claude', 'codex'] })),
    );
    expect(out.get('claude')?.disabled).toBeFalsy();
    expect(out.get('codex')?.disabled).toBeFalsy();
    expect(out.get('cursor')?.disabled).toBe(true);
    expect(out.get('cursor')?.disabledReason).toBe('not-installed');
    expect(out.get('cursor')?.models.every((m) => m.disabled)).toBe(true);
  });

  test('lean-core: inactive built-ins are hidden entirely (not greyed)', () => {
    const out = applyRunnerProviderGroups(
      BASE,
      state({ activeBuiltins: [], availableProviders: ['claude', 'codex'] }),
    );
    const ids = out.map((g) => g.provider);
    expect(ids).toContain('claude'); // non-ACP built-in, always shown
    expect(ids).toContain('codex'); // SDK-backed built-in, always shown
    expect(ids).not.toContain('cursor'); // gated off → hidden, not disabled
  });

  test('external advertised providers are appended and availability-gated', () => {
    const ext: AdvertisedProvider = {
      id: 'myagent',
      label: 'My Agent',
      models: { kind: 'dynamic', defaultModel: 'default' },
      attachmentLimits: { inlineMaxBytes: 1, uploadMaxBytes: 2, hardMaxBytes: 3 },
      auth: { mode: 'runner-preauth' },
    };
    const out = byProvider(
      applyRunnerProviderGroups(BASE, state({ providers: [ext], availableProviders: ['claude'] })),
    );
    expect(out.has('myagent')).toBe(true);
    expect(out.get('myagent')?.disabled).toBe(true); // advertised but not available
    expect(out.get('myagent')?.disabledReason).toBe('not-installed');
  });
});

describe('applySandboxModelGroups (thread-sandboxes)', () => {
  test('Claude stays usable in a sandbox even with every runner offline; others are greyed', () => {
    const offline = applyRunnerProviderGroups(BASE, state({ hasRunner: false }));
    const out = byProvider(applySandboxModelGroups(offline));
    expect(out.get('claude')?.disabled).toBe(false);
    expect(out.get('claude')?.disabledReason).toBeUndefined();
    expect(out.get('claude')?.models.every((m) => !m.disabled)).toBe(true);
    for (const provider of ['codex', 'cursor']) {
      expect(out.get(provider)?.disabled).toBe(true);
      expect(out.get(provider)?.disabledReason).toBe('sandbox-unsupported');
      expect(out.get(provider)?.models.every((m) => m.disabled)).toBe(true);
    }
  });
});

describe('applyRunnerProviderGroups: providers turned off', () => {
  test('hides a Claude or Codex marked off, and keeps the others', () => {
    const out = applyRunnerProviderGroups(
      BASE,
      state({ activeBuiltins: ['cursor', '!claude'], availableProviders: null }),
    );
    expect(out.map((g) => g.provider)).toEqual(['codex', 'cursor']);
  });
});
