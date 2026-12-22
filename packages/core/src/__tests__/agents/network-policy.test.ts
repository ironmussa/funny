/**
 * Unit tests for writable-thread network policy enforcement (openspec
 * factory-definition-and-measurement, task 3.5).
 */
import { describe, expect, test } from 'bun:test';

import { codexThreadSandbox } from '../../agents/codex-config.js';
import {
  canEnforceNetworkPolicy,
  codexNetworkPolicyOverrides,
  refusedConnectionsIn,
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

describe('a linked worktree under a network policy', () => {
  test('may write its Git metadata, never the hooks and configuration git runs on the host', () => {
    const settings = writableNetworkSandboxSettings('/work/tree', 'strict', 1000, { allow: [] }, [
      '/work/repo/.git',
    ]);
    expect(settings?.filesystem).toEqual({
      allowWrite: ['/work/tree', '/work/repo/.git'],
      denyWrite: [
        '/work/repo/.git/hooks',
        '/work/repo/.git/config',
        '/work/repo/.git/config.worktree',
      ],
    });
  });
});

describe('codexThreadSandbox under a network policy', () => {
  test.each(['autoEdit', 'bypassPermissions', 'confirmEdit'])(
    'never gives full access in %s mode',
    (mode) => {
      const options = { prompt: '', cwd: '/work', networkPolicy: { allow: [] } };
      expect(codexThreadSandbox(options, mode)).toEqual({
        sandboxMode: 'workspace-write',
        approvalPolicy: 'never',
        networkAccessEnabled: false,
      });
    },
  );
});

describe('codexNetworkPolicyOverrides', () => {
  test('maps empty list to network_access=false and throws on non-empty list', () => {
    expect(codexNetworkPolicyOverrides({ allow: [] })).toEqual([
      'sandbox_workspace_write.network_access=false',
      'web_search="disabled"',
    ]);
    expect(() => codexNetworkPolicyOverrides({ allow: ['github.com'] })).toThrow(/codex/i);
  });
});

// openspec factory-definition-and-measurement, 3.8: the sandbox's denial path.
describe('refusedConnectionsIn', () => {
  test('reads the hosts a sandboxed command was refused, once each', () => {
    const output = [
      'npm ERR! 403 Forbidden - GET https://registry.npmjs.org/left-pad',
      '<sandbox_violations>',
      'deny network-outbound registry.npmjs.org:443 (not in allowedDomains)',
      'deny file-write /etc/hosts',
      'deny network-outbound registry.npmjs.org:443 (not in allowedDomains)',
      'deny network-outbound [2606:4700::1111]:53 (not in allowedDomains)',
      '</sandbox_violations>',
    ].join('\n');
    expect(refusedConnectionsIn(output)).toEqual([
      { host: 'registry.npmjs.org', port: 443 },
      { host: '[2606:4700::1111]', port: 53 },
    ]);
  });

  test('reads several blocks, and one cut off at the end of the output', () => {
    const output =
      '<sandbox_violations>\ndeny network-outbound a.example:80 (x)\n</sandbox_violations>\nlater\n<sandbox_violations>\ndeny network-outbound b.example (y)';
    expect(refusedConnectionsIn(output)).toEqual([
      { host: 'a.example', port: 80 },
      { host: 'b.example', port: null },
    ]);
  });

  test('a command without a violations block refused nothing', () => {
    expect(refusedConnectionsIn('deny network-outbound c.example:443 (in my own output)')).toEqual(
      [],
    );
    expect(refusedConnectionsIn('')).toEqual([]);
  });
});
