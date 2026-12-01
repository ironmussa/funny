/**
 * The permission callbacks a start hands to the agent: saved "always allow /
 * deny" rules, and the sensitive-path bypass. Moved from
 * agent-lifecycle.test.ts (openspec `agent-launch-plan`); which user and
 * checkout they are built for is agent-startup-launch-plan.test.ts.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { expectDefined } from '../helpers/builders-agents.js';

const mocks = {
  findPermissionRule: vi.fn(),
  runSensitivePathBypass: vi.fn(),
};

mock.module('../../services/permission-rules-client.js', () => ({
  findPermissionRule: (...args: unknown[]) => mocks.findPermissionRule(...args),
}));
mock.module('../../services/sensitive-path-bypass.js', () => ({
  runSensitivePathBypass: (...args: unknown[]) => mocks.runSensitivePathBypass(...args),
}));

import { log } from '../../lib/logger.js';
import {
  buildBypassExecutor,
  buildPermissionRuleLookup,
} from '../../services/agent-startup/permission-hooks.js';

describe('permission hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('permissionRuleLookup returns persisted allow decision', async () => {
    mocks.findPermissionRule.mockResolvedValue({ decision: 'allow' });
    const lookup = expectDefined(buildPermissionRuleLookup('t1', 'user-1', '/tmp/repo'));

    await expect(lookup({ toolName: 'Bash', toolInput: 'ls -la' })).resolves.toEqual({
      decision: 'allow',
    });
    expect(mocks.findPermissionRule).toHaveBeenCalledWith({
      userId: 'user-1',
      projectPath: '/tmp/repo',
      toolName: 'Bash',
      toolInput: 'ls -la',
    });
  });

  test('permissionRuleLookup uses the checkout it was built for', async () => {
    mocks.findPermissionRule.mockResolvedValue({ decision: 'deny' });
    const lookup = expectDefined(
      buildPermissionRuleLookup('t1', 'user-1', '/tmp/repo/.worktrees/feature'),
    );

    await lookup({ toolName: 'Write' });

    expect(mocks.findPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({ projectPath: '/tmp/repo/.worktrees/feature', toolName: 'Write' }),
    );
  });

  test('permissionRuleLookup returns null when lookup fails', async () => {
    const warn = vi.spyOn(log, 'warn');
    mocks.findPermissionRule.mockRejectedValue(new Error('tunnel down'));
    const lookup = expectDefined(buildPermissionRuleLookup('thread-perm-fail', 'user-1', '/r'));

    await expect(lookup({ toolName: 'Read' })).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      'permissionRuleLookup failed',
      expect.objectContaining({
        namespace: 'agent',
        threadId: 'thread-perm-fail',
        toolName: 'Read',
        error: 'tunnel down',
      }),
    );
    warn.mockRestore();
  });

  test('no lookup for a thread with no user', () => {
    expect(buildPermissionRuleLookup('t1', undefined, '/tmp/repo')).toBeUndefined();
  });

  test('bypassExecutor delegates to sensitive path bypass helper', async () => {
    mocks.runSensitivePathBypass.mockResolvedValue({ output: 'written' });
    const bypass = buildBypassExecutor('/tmp/repo');

    await expect(
      bypass({ toolName: 'Write', toolInput: { file_path: '/home/.claude/settings.json' } }),
    ).resolves.toEqual({ output: 'written' });
    expect(mocks.runSensitivePathBypass).toHaveBeenCalledWith({
      toolName: 'Write',
      toolInput: { file_path: '/home/.claude/settings.json' },
      cwd: '/tmp/repo',
    });
  });
});
