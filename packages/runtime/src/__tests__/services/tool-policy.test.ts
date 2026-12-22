/**
 * The runner's side of a thread's tool policy (openspec agent-tool-policy):
 * the copy a creation stores, and the lists a start runs with.
 */
import { describe, expect, mock, test, vi } from 'bun:test';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const savedRules = vi.fn(async (): Promise<object[]> => []);
mock.module('../../services/permission-rules-client.js', () => ({
  listPermissionRules: savedRules,
}));

import { STANDARD_TOOLS } from '@funny/shared/tool-policy';

import { effectiveToolLists, resolveToolPolicy } from '../../services/tool-policy.js';

const profile = (toolPermissions: Record<string, string> | null) => async () => ({
  toolPermissions,
});
const unreadable = async () => {
  throw new Error('data channel down');
};
const stored = (policy: { id: string; allowedTools?: string[]; disallowedTools?: string[] }) =>
  JSON.stringify({ allowedTools: [], disallowedTools: [], ...policy });
const noRules = { savedAllowRules: async () => [] };

describe('resolveToolPolicy', () => {
  test('Default copies the stored permissions; "ask" is in neither list', async () => {
    const policy = await resolveToolPolicy(
      'u-1',
      undefined,
      profile({ Read: 'allow', Bash: 'ask', WebSearch: 'deny' }),
    );
    expect(policy._unsafeUnwrap()).toEqual({
      id: 'default',
      allowedTools: ['Read'],
      disallowedTools: ['WebSearch'],
    });
    expect((await resolveToolPolicy('u-1', 'default', profile({})))._unsafeUnwrap().id).toBe(
      'default',
    );
  });

  test('an owner with no saved permissions, or no profile, allows every standard tool', async () => {
    for (const read of [profile(null), async () => null]) {
      expect((await resolveToolPolicy('u-1', undefined, read))._unsafeUnwrap()).toEqual({
        id: 'default',
        allowedTools: [...STANDARD_TOOLS],
        disallowedTools: [],
      });
    }
  });

  test('Orchestrator stores its id and reads no profile', async () => {
    const read = vi.fn(unreadable);
    expect((await resolveToolPolicy('u-1', 'orchestrator', read))._unsafeUnwrap()).toEqual({
      id: 'orchestrator',
      allowedTools: [],
      disallowedTools: [],
    });
    expect(read).not.toHaveBeenCalled();
  });

  test('an unknown id is refused', async () => {
    const policy = await resolveToolPolicy('u-1', 'admin', profile(null));
    expect(policy._unsafeUnwrapErr().kind).toBe('unknown-policy');
  });

  test('a profile that cannot be read fails', async () => {
    const policy = await resolveToolPolicy('u-1', undefined, unreadable);
    expect(policy._unsafeUnwrapErr().kind).toBe('profile-unreadable');
  });
});

describe('effectiveToolLists', () => {
  const thread = (toolPolicy: string | null) => ({ userId: 'u-1', toolPolicy });

  test('a stored copy is used as it is: Preferences changed since do not apply', async () => {
    const lists = await effectiveToolLists(
      {
        thread: thread(
          stored({ id: 'default', allowedTools: ['Read'], disallowedTools: ['WebSearch'] }),
        ),
        projectPath: '/repo',
      },
      { readProfile: profile({ WebSearch: 'allow' }), ...noRules },
    );
    expect(lists).toEqual({
      policy: 'default',
      allowedTools: ['Read'],
      disallowedTools: ['WebSearch'],
    });
  });

  test("a thread from before the change runs with its owner's permissions as they are now", async () => {
    const lists = await effectiveToolLists(
      { thread: thread(null), projectPath: '/repo' },
      { readProfile: profile({ Read: 'allow', WebSearch: 'deny' }), ...noRules },
    );
    expect(lists).toEqual({
      policy: 'default',
      allowedTools: ['Read'],
      disallowedTools: ['WebSearch'],
    });
  });

  test('a thread from before the change whose profile cannot be read: nothing is allowed, so every tool asks', async () => {
    const lists = await effectiveToolLists(
      { thread: thread(null), projectPath: '/repo' },
      { readProfile: unreadable, ...noRules },
    );
    expect(lists).toEqual({ policy: 'default', allowedTools: [], disallowedTools: [] });
  });

  test('saved "always allow" rules are added, never over a tool the policy denies', async () => {
    const lists = await effectiveToolLists(
      {
        thread: thread(
          stored({ id: 'default', allowedTools: ['Read'], disallowedTools: ['WebSearch'] }),
        ),
        projectPath: '/repo',
      },
      { savedAllowRules: async () => ['Bash', 'WebSearch'] },
    );
    expect(lists.allowedTools).toEqual(['Read', 'Bash']);
    expect(lists.disallowedTools).toEqual(['WebSearch']);
  });

  test('a rule with a pattern allows no tool by name: the hook looks it up per call', async () => {
    savedRules.mockResolvedValueOnce([
      { toolName: 'Bash', pattern: 'git', decision: 'allow' },
      { toolName: 'WebFetch', pattern: null, decision: 'allow' },
      { toolName: 'Edit', pattern: null, decision: 'deny' },
    ]);
    const lists = await effectiveToolLists({
      thread: thread(stored({ id: 'default', allowedTools: ['Read'] })),
      projectPath: '/repo',
    });
    expect(lists.allowedTools).toEqual(['Read', 'WebFetch']);
  });

  test("a trusted creator's lists: its allowed list replaces the policy's, its denied list adds to it", async () => {
    const lists = await effectiveToolLists(
      {
        thread: thread(
          stored({ id: 'default', allowedTools: ['Read', 'Edit'], disallowedTools: ['WebSearch'] }),
        ),
        projectPath: '/repo',
        override: { allowedTools: ['Read', 'WebSearch'], disallowedTools: ['Bash'] },
      },
      noRules,
    );
    expect(lists.allowedTools).toEqual(['Read']);
    expect(lists.disallowedTools).toEqual(['WebSearch', 'Bash']);
  });

  test('an orchestrator: no approval, saved rule or creator list allows what it refuses', async () => {
    const lists = await effectiveToolLists(
      {
        thread: thread(stored({ id: 'orchestrator' })),
        projectPath: '/repo',
        override: { allowedTools: ['Edit', 'Read'] },
      },
      { savedAllowRules: async () => ['Bash', 'Write', 'Grep'] },
    );
    expect(lists.policy).toBe('orchestrator');
    expect(lists.allowedTools).toEqual(['Read', 'Grep']);
  });

  test('an orchestrator with no override is allowed its own tools without asking', async () => {
    const lists = await effectiveToolLists(
      { thread: thread(stored({ id: 'orchestrator' })), projectPath: undefined },
      noRules,
    );
    expect(lists.allowedTools).toEqual(expect.arrayContaining(['Read', 'WebSearch', 'Task']));
    expect(lists.allowedTools).not.toContain('Bash');
    expect(lists.allowedTools).not.toContain('Edit');
  });
});
