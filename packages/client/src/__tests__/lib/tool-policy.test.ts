import { describe, expect, test } from 'bun:test';

import { effectiveToolPolicy, orchestratorUnavailableReason } from '@/lib/tool-policy';

// openspec agent-tool-policy: what the compose form offers.
describe('orchestratorUnavailableReason', () => {
  test('available on Claude outside a sandbox', () => {
    expect(orchestratorUnavailableReason({ provider: 'claude', runtime: 'local' })).toBeNull();
    expect(orchestratorUnavailableReason({ provider: 'claude' })).toBeNull();
  });

  test('says it needs Claude on any other provider, or with none chosen', () => {
    for (const provider of ['codex', 'gemini', 'antigravity', undefined]) {
      expect(orchestratorUnavailableReason({ provider })).toBe(
        'toolPolicy.orchestratorNeedsClaude',
      );
    }
  });

  test('says it is not available in a sandbox', () => {
    expect(orchestratorUnavailableReason({ provider: 'claude', runtime: 'sandbox' })).toBe(
      'toolPolicy.orchestratorNoSandbox',
    );
  });
});

describe('effectiveToolPolicy', () => {
  test('the chosen policy where it is available, else Default', () => {
    expect(effectiveToolPolicy('orchestrator', { provider: 'claude' })).toBe('orchestrator');
    expect(effectiveToolPolicy('orchestrator', { provider: 'codex' })).toBe('default');
    expect(effectiveToolPolicy('default', { provider: 'claude' })).toBe('default');
    expect(effectiveToolPolicy(undefined, { provider: 'claude' })).toBe('default');
  });
});
