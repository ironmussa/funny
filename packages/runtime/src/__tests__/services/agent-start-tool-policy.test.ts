import { beforeEach, describe, expect, test } from 'bun:test';

import type { AgentModel } from '@funny/shared/models';

import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';
import { cleanupThreadActor } from '../../services/thread-status-machine.js';
/**
 * Every start of a thread's agent runs under the thread's tool policy
 * (openspec agent-tool-policy), over a real `AgentLifecycleManager`: the lists
 * the spawn gets come from the thread row, whoever starts the agent.
 *
 * Before this change the lists came from the caller: a browser sent them with
 * each message, so a start funny made on its own (a watcher, the end of a
 * command) ran with none of the owner's denials.
 */
import { edges, createStartHarness, resetEdges } from '../helpers/agent-start-harness.js';

const THREAD_ID = 'thread-policy';
const OWNER = 'user-1';
const PROJECT = { id: 'proj-1', path: '/tmp/repo', systemPrompt: null, followUpMode: 'queue' };

const stored = (policy: { id: string; allowedTools?: string[]; disallowedTools?: string[] }) =>
  JSON.stringify({ allowedTools: [], disallowedTools: [], ...policy });

function setup(thread: Partial<RuntimeThreadRecord>) {
  const h = createStartHarness();
  h.seedThread({ id: THREAD_ID, userId: OWNER, status: 'completed', ...thread });
  edges.getProject.mockImplementation(async (id: string) =>
    id === 'proj-1' ? PROJECT : undefined,
  );
  return h;
}

type Harness = ReturnType<typeof createStartHarness>;

/** How each starter in the runner calls `startAgent`: none passes a tool list. */
const starters: {
  name: string;
  start: (h: Harness) => ReturnType<Harness['lifecycle']['startAgent']>;
}[] = [
  {
    name: "the owner's message (sendMessage)",
    start: (h) =>
      h.lifecycle.startAgent(
        THREAD_ID,
        'hello',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
        undefined,
        false,
        undefined,
        false,
      ),
  },
  {
    name: 'a queued follow-up (the queue handler)',
    start: (h) =>
      h.handlerCtx.startAgent(
        THREAD_ID,
        'queued',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
        false,
      ),
  },
  {
    name: 'a watcher wake (funny_watch → sendMessage)',
    start: (h) => h.lifecycle.startAgent(THREAD_ID, '[watcher] check the PR', '/tmp/repo'),
  },
  {
    name: 'the end or a report of a command (wakeAgent)',
    start: (h) =>
      h.lifecycle.startAgent(
        THREAD_ID,
        'The command finished with exit code 0.',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
        undefined,
        true,
      ),
  },
  {
    name: 'a message from another thread',
    start: (h) =>
      h.handlerCtx.startAgent(
        THREAD_ID,
        'Message from your owner\'s thread "A": do X',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
        true,
      ),
  },
  {
    name: 'a resume after a restart',
    start: (h) => h.lifecycle.startAgent(THREAD_ID, 'continue', '/tmp/repo', 'sonnet', 'autoEdit'),
  },
];

const spawned = () => edges.spawn.mock.calls.at(-1)![0];

describe("every start runs under the thread's tool policy", () => {
  beforeEach(() => {
    resetEdges();
    cleanupThreadActor(THREAD_ID);
  });

  describe.each(starters)('$name', ({ start }) => {
    test('a stored Default copy: its lists, and a denied tool stays denied', async () => {
      const h = setup({
        toolPolicy: stored({
          id: 'default',
          allowedTools: ['Read', 'Edit'],
          disallowedTools: ['WebSearch'],
        }),
      });
      // Preferences changed since the thread was created: they do not apply to it.
      edges.getProfile.mockImplementation(async () => ({
        toolPermissions: { WebSearch: 'allow' },
      }));

      expect((await start(h)).isOk()).toBe(true);

      expect(spawned().allowedTools).toEqual(['Read', 'Edit']);
      expect(spawned().disallowedTools).toEqual(['WebSearch']);
      expect(spawned().toolPolicy).toBe('default');
    });

    test("a thread from before the change: its owner's stored permissions as they are now", async () => {
      const h = setup({ toolPolicy: null });
      edges.getProfile.mockImplementation(async () => ({
        toolPermissions: { Read: 'allow', Bash: 'ask', WebSearch: 'deny' },
      }));

      expect((await start(h)).isOk()).toBe(true);

      expect(spawned().allowedTools).toEqual(['Read']);
      expect(spawned().disallowedTools).toEqual(['WebSearch']);
    });

    test('an orchestrator: the policy reaches the provider, with nothing it refuses allowed', async () => {
      const h = setup({ toolPolicy: stored({ id: 'orchestrator' }) });
      // An "always allow" rule for Bash in the project does not open it.
      edges.listPermissionRules.mockImplementation(async () => [
        { toolName: 'Bash', decision: 'allow' },
      ]);

      expect((await start(h)).isOk()).toBe(true);

      expect(spawned().toolPolicy).toBe('orchestrator');
      expect(spawned().allowedTools).not.toContain('Bash');
      expect(spawned().allowedTools).toContain('Read');
    });
  });

  test('every starter gives the same lists for the same thread', async () => {
    const seen: string[] = [];
    for (const { start } of starters) {
      resetEdges();
      cleanupThreadActor(THREAD_ID);
      const h = setup({
        toolPolicy: stored({ id: 'default', allowedTools: ['Read'], disallowedTools: ['Bash'] }),
      });
      edges.listPermissionRules.mockImplementation(async () => [
        { toolName: 'Grep', decision: 'allow' },
      ]);
      expect((await start(h)).isOk()).toBe(true);
      const { allowedTools, disallowedTools, toolPolicy } = spawned();
      seen.push(JSON.stringify({ allowedTools, disallowedTools, toolPolicy }));
    }
    expect(new Set(seen).size).toBe(1);
    expect(JSON.parse(seen[0]!)).toEqual({
      allowedTools: ['Read', 'Grep'],
      disallowedTools: ['Bash'],
      toolPolicy: 'default',
    });
  });

  test('saved rules are read for the checkout the thread works in', async () => {
    const h = setup({
      mode: 'worktree',
      worktreePath: '/tmp/repo/.worktrees/feature',
      toolPolicy: stored({ id: 'default' }),
    });
    await h.lifecycle.startAgent(THREAD_ID, 'hello', '/tmp/repo');
    expect(edges.listPermissionRules).toHaveBeenCalledWith({
      userId: OWNER,
      projectPath: '/tmp/repo/.worktrees/feature',
    });
  });

  // A trusted creator on the server (an automation, a factory step) sets lists
  // for one start; they come in through `toolOverride`, never a browser's body.
  test("a creator's lists apply on top of the policy for that start only", async () => {
    const h = setup({
      toolPolicy: stored({ id: 'default', allowedTools: ['Read', 'Edit'], disallowedTools: [] }),
    });
    await h.lifecycle.startAgent(
      THREAD_ID,
      'step',
      '/tmp/repo',
      'sonnet',
      'autoEdit',
      undefined,
      ['Bash'],
      undefined,
    );
    expect(spawned().disallowedTools).toEqual(['Bash']);
    expect(spawned().allowedTools).toEqual(['Read', 'Edit']);
  });

  describe('a provider that applies no tool list', () => {
    const startOn = (h: Harness, provider: string, denied?: string[]) =>
      h.lifecycle.startAgent(
        THREAD_ID,
        'go',
        '/tmp/repo',
        'default',
        'autoEdit',
        undefined,
        denied,
        undefined,
        provider,
      );

    test.each(['codex', 'antigravity', 'llm-api'])(
      '%s does not start with a tool its owner denied',
      async (provider) => {
        const h = setup({ toolPolicy: stored({ id: 'default', disallowedTools: ['Bash'] }) });
        const result = await startOn(h, provider);
        expect(result.isErr() && result.error.message).toContain('denies Bash');
        expect(edges.spawn).not.toHaveBeenCalled();
      },
    );

    test("codex does not start with a creator's denied list, unless the thread is read-only", async () => {
      const denied = ['Edit', 'Write', 'Bash', 'NotebookEdit'];
      const writable = setup({ toolPolicy: stored({ id: 'default' }) });
      expect((await startOn(writable, 'codex', denied)).isErr()).toBe(true);

      resetEdges();
      cleanupThreadActor(THREAD_ID);
      const readOnly = setup({ toolPolicy: stored({ id: 'default' }), readOnly: 1 });
      const started = await startOn(readOnly, 'codex', denied);
      expect(started.isErr() ? started.error.message : null).toBeNull();
    });

    test('codex starts when nothing is denied', async () => {
      const h = setup({ toolPolicy: stored({ id: 'default' }) });
      expect((await startOn(h, 'codex')).isOk()).toBe(true);
    });
  });

  describe('an approval (approveToolCall)', () => {
    const approve = (h: Harness, tool: string) =>
      h.lifecycle.startAgent(
        THREAD_ID,
        `The user has approved the use of ${tool}. Please proceed with using it.`,
        '/tmp/repo',
        'sonnet',
        'confirmEdit',
        undefined,
        undefined,
        undefined,
        'claude',
        undefined,
        undefined,
        undefined,
        undefined,
        { toolName: tool, toolInput: 'git push' },
      );

    test("hands the approved call to the agent, and leaves the thread's lists alone", async () => {
      const h = setup({
        toolPolicy: stored({
          id: 'default',
          allowedTools: ['Read'],
          disallowedTools: ['WebSearch'],
        }),
      });
      expect((await approve(h, 'Bash')).isOk()).toBe(true);
      expect(spawned().allowedTools).toEqual(['Read']);
      expect(spawned().approvedCall).toEqual({ toolName: 'Bash', toolInput: 'git push' });
      expect(spawned().disallowedTools).toEqual(['WebSearch']);
    });

    test('names the whole input when the card showed it cut short', async () => {
      const h = setup({ toolPolicy: stored({ id: 'default' }) });
      const whole = JSON.stringify({ file_path: '/x', content: 'y'.repeat(4000) });
      h.state.pendingPermissionRequest.set(THREAD_ID, {
        toolName: 'Write',
        toolInput: whole,
        toolUseId: 'tu-1',
      });
      expect((await approve(h, 'Write')).isOk()).toBe(true);
      expect(spawned().approvedCall).toEqual({ toolName: 'Write', toolInput: whole });
    });

    test('cannot add a tool the policy refuses (an orchestrator and Bash)', async () => {
      const h = setup({ toolPolicy: stored({ id: 'orchestrator' }) });
      expect((await approve(h, 'Bash')).isOk()).toBe(true);
      expect(spawned().allowedTools).not.toContain('Bash');
      expect(spawned().toolPolicy).toBe('orchestrator');
    });
  });

  test('a thread of a provider funny removed fails with the reason, in every mode', async () => {
    for (const mode of ['autoEdit', 'plan', 'confirmEdit'] as const) {
      cleanupThreadActor(THREAD_ID);
      const h = setup({ provider: 'deepagent', toolPolicy: stored({ id: 'default' }) });
      const none = undefined;
      const started = await h.lifecycle.startAgent(
        ...([
          THREAD_ID,
          'go',
          '/tmp/repo',
          // SAFETY: the model an old Deep Agent row holds, no longer in the union.
          'minimax-m2.7' as AgentModel,
          mode,
          none,
          none,
          none,
          'deepagent',
        ] as const),
      );
      expect(started._unsafeUnwrapErr().message).toContain('Deep Agent is no longer part of funny');
      // Never handed to another provider.
      expect(edges.spawn).not.toHaveBeenCalled();
    }
  });

  describe('a policy that refuses tools starts only where funny can refuse the call', () => {
    test('an orchestrator on Codex does not start, and the thread says why', async () => {
      const h = setup({ provider: 'codex', toolPolicy: stored({ id: 'orchestrator' }) });

      const result = await h.lifecycle.startAgent(
        THREAD_ID,
        'plan',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'codex',
      );

      expect(result.isErr()).toBe(true);
      expect(edges.spawn).not.toHaveBeenCalled();
      expect(h.threads.get(THREAD_ID)?.status).toBe('failed');
      // Not moved to another provider.
      expect(h.threads.get(THREAD_ID)?.provider).toBe('codex');
      const errors = h.eventsOf(THREAD_ID, 'agent:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].data.error).toContain('The Orchestrator policy needs Claude');
    });

    test('an orchestrator on Claude starts', async () => {
      const h = setup({ toolPolicy: stored({ id: 'orchestrator' }) });
      expect((await h.lifecycle.startAgent(THREAD_ID, 'plan', '/tmp/repo')).isOk()).toBe(true);
      expect(edges.spawn).toHaveBeenCalledTimes(1);
    });

    test('a Default thread on Codex starts as today', async () => {
      const h = setup({ provider: 'codex', toolPolicy: stored({ id: 'default' }) });
      const result = await h.lifecycle.startAgent(
        THREAD_ID,
        'go',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'codex',
      );
      expect(result.isOk()).toBe(true);
      expect(edges.spawn).toHaveBeenCalledTimes(1);
    });
  });
});
