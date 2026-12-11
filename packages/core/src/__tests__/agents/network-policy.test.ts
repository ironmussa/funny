/**
 * Unit tests for writable-thread network policy enforcement (openspec
 * factory-definition-and-measurement, task 3.5).
 */
import { describe, expect, test } from 'bun:test';

import {
  canEnforceNetworkPolicy,
  codexNetworkPolicyOverrides,
  writableNetworkSandboxSettings,
} from '../../agents/network-policy.js';

describe('canEnforceNetworkPolicy', () => {
  test('allows claude with any host list (empty or non-empty)', () => {
    expect(canEnforceNetworkPolicy('claude', { allow: [] })).toEqual({ ok: true });
    expect(
      canEnforceNetworkPolicy('claude', { allow: ['github.com', 'registry.npmjs.org'] }),
    ).toEqual({
      ok: true,
    });
  });

  test('allows codex only for an empty allow-list and fails closed for non-empty lists', () => {
    expect(canEnforceNetworkPolicy('codex', { allow: [] })).toEqual({ ok: true });
    const nonEmpty = canEnforceNetworkPolicy('codex', { allow: ['github.com'] });
    expect(nonEmpty.ok).toBe(false);
    if (!nonEmpty.ok) expect(nonEmpty.reason).toContain('codex');
  });

  test('fails closed for providers without sandbox network enforcement', () => {
    const gemini = canEnforceNetworkPolicy('gemini', { allow: [] });
    expect(gemini.ok).toBe(false);
    if (!gemini.ok) expect(gemini.reason).toContain('gemini');
  });
});

describe('writableNetworkSandboxSettings', () => {
  test('builds strict sandbox settings with writable cwd and strict allow-list', () => {
    const settings = writableNetworkSandboxSettings('/work/repo', 'strict', 1000, {
      allow: ['github.com', 'registry.npmjs.org'],
    });
    expect(settings).toEqual({
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: ['/work/repo'] },
      network: {
        allowedDomains: ['github.com', 'registry.npmjs.org'],
        strictAllowlist: true,
      },
    });
  });

  test('includes escape socket denylist and allowAllUnixSockets in socket-denylist mode', () => {
    const settings = writableNetworkSandboxSettings('/work/repo', 'socket-denylist', 1000, {
      allow: ['github.com'],
    });
    expect(settings?.enabled).toBe(true);
    expect(settings?.filesystem?.allowWrite).toEqual(['/work/repo']);
    expect(settings?.filesystem?.denyRead?.length).toBeGreaterThan(0);
    expect(settings?.network).toEqual({
      allowedDomains: ['github.com'],
      strictAllowlist: true,
      allowAllUnixSockets: true,
    });
  });
});

describe('codexNetworkPolicyOverrides', () => {
  test('maps empty list to network_access=false and throws on non-empty list', () => {
    expect(codexNetworkPolicyOverrides({ allow: [] })).toEqual([
      'sandbox_workspace_write.network_access=false',
    ]);
    expect(() => codexNetworkPolicyOverrides({ allow: ['github.com'] })).toThrow(/codex/i);
  });
});
