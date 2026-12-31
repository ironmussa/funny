import { spyOn } from 'bun:test';
import { EventEmitter } from 'events';

import type {
  IAgentProcess,
  IAgentProcessFactory,
  AgentProcessOptions,
} from '../agents/interfaces.js';
import {
  AgentOrchestrator,
  buildEffectivePrompt,
  DEFAULT_RESUME_PREFIX,
  extractSlashCommandName,
  type IdleReapPolicy,
  isPureSlashCommand,
} from '../agents/orchestrator.js';
import type { CLIMessage } from '../agents/types.js';

// ── Mock process ────────────────────────────────────────────────

class MockProcess extends EventEmitter implements IAgentProcess {
  #exited = false;
  public started = false;
  public options: AgentProcessOptions;

  constructor(opts: AgentProcessOptions) {
    super();
    this.options = opts;
  }

  start(): void {
    this.started = true;
    // Emit init so the resume handler's gotMessage flag gets set
    this.emit('message', {
      type: 'system',
      subtype: 'init',
      session_id: this.options.sessionId ?? 'mock-sess',
      tools: [],
      cwd: this.options.cwd ?? '/tmp',
    });
  }

  async kill(): Promise<void> {
    this.#exited = true;
  }

  get exited(): boolean {
    return this.#exited;
  }

  simulateMessage(msg: CLIMessage): void {
    this.emit('message', msg);
  }

  simulateExit(code: number | null = 0): void {
    this.#exited = true;
    this.emit('exit', code);
  }

  simulateError(err: Error): void {
    this.emit('error', err);
  }

  simulateSessionInvalidated(): void {
    this.emit('session-invalidated');
  }
}

// ── Silent mock that does NOT emit init on start ────────────────

class SilentMockProcess extends MockProcess {
  start(): void {
    this.started = true;
    // Intentionally does NOT emit any message
  }
}

// ── Steerable mock (live multi-turn) ────────────────────────────
// Implements sendPrompt + steerPrompt and stays alive after start, so the
// orchestrator's warm-reuse / steer branches engage (mirrors a steerable
// SDKClaudeProcess).

class SteerableMockProcess extends MockProcess {
  public sendPromptCalls: string[] = [];
  public steerPromptCalls: string[] = [];

  async sendPrompt(prompt: string): Promise<void> {
    this.sendPromptCalls.push(prompt);
  }

  async steerPrompt(prompt: string): Promise<void> {
    this.steerPromptCalls.push(prompt);
  }
}

// ── Helpers ─────────────────────────────────────────────────────

/** A process factory that records every process it creates, typed by its process class. */
class MockProcessFactory<P extends MockProcess> implements IAgentProcessFactory {
  readonly processes: P[] = [];

  constructor(private readonly ProcessClass: new (opts: AgentProcessOptions) => P) {}

  /** The most recent process; fails the test when none was created yet. */
  get lastProcess(): P {
    const last = this.processes.at(-1);
    if (!last) throw new Error('the factory has not created a process yet');
    return last;
  }

  create(opts: AgentProcessOptions): IAgentProcess {
    const proc = new this.ProcessClass(opts);
    this.processes.push(proc);
    return proc;
  }
}

function createFactory<P extends MockProcess>(
  ProcessClass: new (opts: AgentProcessOptions) => P,
): MockProcessFactory<P> {
  return new MockProcessFactory(ProcessClass);
}

function baseOpts(overrides?: Record<string, any>) {
  return {
    threadId: 't1',
    prompt: 'test prompt',
    cwd: '/tmp/repo',
    provider: 'claude' as const,
    model: 'sonnet' as const,
    permissionMode: 'autoEdit' as const,
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────────

describe('isPureSlashCommand', () => {
  test.each([
    '/compact',
    '/clear',
    '/compact keep the API-design notes',
    '  /compact  ',
    '/opsx:apply',
    '/skill-creator:skill-creator make a thing',
  ])('detects %j as a slash command', (p) => expect(isPureSlashCommand(p)).toBe(true));

  test.each([
    'please /compact this',
    'read /etc/hosts',
    '/home/user/file.ts',
    '//comment',
    '/123abc',
    '/opsx:/apply',
    'compact',
    '',
  ])('does NOT treat %j as a slash command', (p) => expect(isPureSlashCommand(p)).toBe(false));
});

describe('extractSlashCommandName', () => {
  test.each([
    ['/compact', 'compact'],
    ['/compact keep the API-design notes', 'compact'],
    ['  /context  ', 'context'],
    ['/model opus', 'model'],
    ['/opsx:apply', 'opsx:apply'],
    ['/skill-creator:skill-creator make a thing', 'skill-creator:skill-creator'],
  ])('extracts the command name from %j', (input, expected) =>
    expect(extractSlashCommandName(input)).toBe(expected),
  );

  test.each(['please /compact', '/home/user/file.ts', '/123', '/opsx:/apply', '', 'compact'])(
    'returns null for %j',
    (p) => expect(extractSlashCommandName(p)).toBeNull(),
  );
});

describe('buildEffectivePrompt', () => {
  test('prepends the resume prefix to a normal resumed prompt', () => {
    const out = buildEffectivePrompt('keep going', { isResume: true });
    expect(out).toBe(`${DEFAULT_RESUME_PREFIX}\n\nkeep going`);
  });

  test('uses the caller-supplied resumePrefix when provided', () => {
    const out = buildEffectivePrompt('keep going', { isResume: true, resumePrefix: '[PREFIX]' });
    expect(out).toBe('[PREFIX]\n\nkeep going');
  });

  test('leaves a slash command verbatim on resume (the bug fix)', () => {
    expect(
      buildEffectivePrompt('/compact', { isResume: true, resumePrefix: '[PREVIEWABLE]' }),
    ).toBe('/compact');
  });

  test('never prefixes when not resuming', () => {
    expect(buildEffectivePrompt('hello', { isResume: false })).toBe('hello');
  });
});

describe('AgentOrchestrator', () => {
  let orchestrator: AgentOrchestrator;
  let factory: MockProcessFactory<MockProcess>;

  beforeEach(() => {
    factory = createFactory(MockProcess);
    orchestrator = new AgentOrchestrator(factory);
  });

  // ── startAgent ─────────────────────────────────────────────

  describe('startAgent', () => {
    test('ask mode removes its tools on top of the ones the thread denies', async () => {
      await orchestrator.startAgent(
        baseOpts({ permissionMode: 'ask', disallowedTools: ['WebFetch', 'Bash'] }),
      );
      expect(factory.lastProcess.options.disallowedTools).toEqual([
        'Edit',
        'Write',
        'Bash',
        'NotebookEdit',
        'TodoWrite',
        'WebFetch',
      ]);
    });

    test('an agent held to a network policy gets it, and no web tool', async () => {
      await orchestrator.startAgent(
        baseOpts({ networkPolicy: { allow: ['github.com'] }, disallowedTools: ['Task'] }),
      );
      expect(factory.lastProcess.options.networkPolicy).toEqual({ allow: ['github.com'] });
      expect(factory.lastProcess.options.disallowedTools).toEqual([
        'Task',
        'WebFetch',
        'WebSearch',
      ]);
    });

    test('a live process does not serve a start with other hosts', async () => {
      const live = createFactory(SteerableMockProcess);
      const reusing = new AgentOrchestrator(live);
      await reusing.startAgent(baseOpts({ networkPolicy: { allow: ['a.example', 'b.example'] } }));
      await reusing.startAgent(baseOpts({ networkPolicy: { allow: ['b.example', 'a.example'] } }));
      expect(live.processes).toHaveLength(1);
      await reusing.startAgent(baseOpts({ networkPolicy: { allow: ['a.example'] } }));
      expect(live.processes).toHaveLength(2);
      await reusing.startAgent(baseOpts());
      expect(live.processes).toHaveLength(3);
      expect(live.lastProcess.options.networkPolicy).toBeUndefined();
    });

    test('a provider that cannot hold a network policy does not start', async () => {
      const start = orchestrator.startAgent(
        baseOpts({ provider: 'gemini', networkPolicy: { allow: [] } }),
      );
      await expect(start).rejects.toThrow(/cannot enforce a network policy/);
      expect(factory.processes).toHaveLength(0);
    });

    test('creates and starts a process', async () => {
      await orchestrator.startAgent(baseOpts());

      expect(factory.lastProcess.started).toBe(true);
      expect(orchestrator.isRunning('t1')).toBe(true);
    });

    test('emits agent:started event', async () => {
      const events: string[] = [];
      orchestrator.on('agent:started', (id) => events.push(id));

      await orchestrator.startAgent(baseOpts());

      expect(events).toEqual(['t1']);
    });

    test('emits agent:session-cleared when fresh process reports session-invalidated', async () => {
      const clearedSessions: string[] = [];
      orchestrator.on('agent:session-cleared', (id) => clearedSessions.push(id));

      await orchestrator.startAgent(baseOpts());
      factory.lastProcess.simulateSessionInvalidated();

      expect(clearedSessions).toEqual(['t1']);
    });

    test('kills existing process before starting new one', async () => {
      await orchestrator.startAgent(baseOpts());
      const first = factory.lastProcess;

      await orchestrator.startAgent(baseOpts({ prompt: 'second' }));

      expect(first.exited).toBe(true);
      expect(factory.lastProcess).not.toBe(first);
    });

    test('does not let a stopped previous process suppress replacement results', async () => {
      const results: CLIMessage[] = [];
      orchestrator.on('agent:message', (_id, msg) => {
        if (msg.type === 'result') results.push(msg);
      });

      await orchestrator.startAgent(baseOpts());
      const first = factory.lastProcess;

      await orchestrator.startAgent(baseOpts({ prompt: 'second' }));
      const second = factory.lastProcess;

      expect(second).not.toBe(first);

      second.simulateMessage({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 5000,
        num_turns: 1,
        total_cost_usd: 0.01,
        session_id: 'sess-2',
      });

      expect(results).toHaveLength(1);
      expect(results[0]?.session_id).toBe('sess-2');
    });

    test('ignores stale messages from a replaced process', async () => {
      const results: CLIMessage[] = [];
      orchestrator.on('agent:message', (_id, msg) => {
        if (msg.type === 'result') results.push(msg);
      });

      await orchestrator.startAgent(baseOpts());
      const first = factory.lastProcess;

      await orchestrator.startAgent(baseOpts({ prompt: 'second' }));

      // The old process can exit after the replacement is already active.
      first.simulateExit(null);
      first.simulateMessage({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 5000,
        num_turns: 1,
        total_cost_usd: 0.01,
        session_id: 'stale-sess',
      });

      expect(results).toHaveLength(0);
      expect(orchestrator.isRunning('t1')).toBe(true);
    });

    test('passes resolved model ID to process', async () => {
      await orchestrator.startAgent(baseOpts({ model: 'opus' }));

      expect(factory.lastProcess.options.model).toBe('claude-opus-4-6[1m]');
    });

    test('passes permission mode to process', async () => {
      await orchestrator.startAgent(baseOpts({ permissionMode: 'autoEdit' }));

      expect(factory.lastProcess.options.permissionMode).toBe('bypassPermissions');
    });

    test('forwards fastMode to process options', async () => {
      await orchestrator.startAgent(baseOpts({ fastMode: true }));

      expect(factory.lastProcess.options.fastMode).toBe(true);
    });

    test('forwards steerable to process options', async () => {
      await orchestrator.startAgent(baseOpts({ steerable: true }));

      expect(factory.lastProcess.options.steerable).toBe(true);
    });

    test('passes allowed tools to process', async () => {
      await orchestrator.startAgent(baseOpts());

      // Claude default tools should be passed
      expect(factory.lastProcess.options.allowedTools).toContain('Read');
      expect(factory.lastProcess.options.allowedTools).toContain('Edit');
    });

    test('uses custom allowedTools when provided', async () => {
      await orchestrator.startAgent(baseOpts({ allowedTools: ['Read'] }));

      expect(factory.lastProcess.options.allowedTools).toEqual(['Read']);
    });

    test('a read-only Claude agent gets only reading tools, no MCP server and no checks redirect', async () => {
      await orchestrator.startAgent(
        baseOpts({
          readOnly: true,
          allowedTools: ['Read', 'Edit'],
          mcpServers: { funny: {} },
          redirectChecks: true,
        }),
      );
      const options = factory.lastProcess.options;
      expect(options.readOnly).toBe(true);
      expect(options.allowedTools).toEqual([
        'Read',
        'Glob',
        'Grep',
        'Bash',
        'TodoWrite',
        'Agent',
        'Task',
      ]);
      expect(options.mcpServers).toBeUndefined();
      expect(options.redirectChecks).toBe(false);
    });

    test('a read-only Codex agent runs in plan mode, which is its read-only sandbox', async () => {
      await orchestrator.startAgent(
        baseOpts({ provider: 'codex', model: 'gpt-5.5', readOnly: true }),
      );
      expect(factory.lastProcess.options.originalPermissionMode).toBe('plan');
    });

    test('a read-only agent on a provider without a sandbox does not start', async () => {
      await expect(
        orchestrator.startAgent(baseOpts({ provider: 'gemini', model: undefined, readOnly: true })),
      ).rejects.toThrow('may only read');
      expect(factory.processes).toHaveLength(0);
    });

    test('a read-only agent stays read-only when its session resumes', async () => {
      await orchestrator.startAgent(baseOpts({ readOnly: true, sessionId: 's1' }));
      expect(factory.lastProcess.options.permissionMode).toBe('plan');
    });
  });

  // ── Steering (live multi-turn) ─────────────────────────────────

  describe('steering', () => {
    let steerFactory: MockProcessFactory<SteerableMockProcess>;
    let orch: AgentOrchestrator;

    beforeEach(() => {
      steerFactory = createFactory(SteerableMockProcess);
      orch = new AgentOrchestrator(steerFactory);
    });

    test('steer redirects the live turn via steerPrompt without respawning', async () => {
      await orch.startAgent(baseOpts({ steerable: true }));
      const proc = steerFactory.lastProcess;

      await orch.startAgent(baseOpts({ steerable: true, steer: true, prompt: 'redirect' }));

      expect(proc.steerPromptCalls).toEqual(['redirect']);
      expect(proc.sendPromptCalls).toEqual([]);
      // Same live process — no kill + respawn (partial output preserved).
      expect(steerFactory.lastProcess).toBe(proc);
      expect(proc.exited).toBe(false);
    });

    describe('a message that brings no options (thread-message-steer)', () => {
      const result: CLIMessage = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        num_turns: 1,
        session_id: 's1',
      } as CLIMessage;

      test('steers the open turn whatever the options its process was started with', async () => {
        await orch.startAgent(baseOpts({ effort: 'low', secretsKey: 'k1' }));
        const proc = steerFactory.lastProcess;

        expect((await orch.steerLiveTurn('t1', 'redirect')).isOk()).toBe(true);
        expect(proc.steerPromptCalls).toEqual(['redirect']);
        expect(proc.exited).toBe(false);
      });

      test('never cuts deep thinking: the effort is the live process’s', async () => {
        await orch.startAgent(baseOpts({ provider: 'claude', effort: 'xhigh' }));
        expect(orch.liveTurn('t1')).toEqual({ effort: 'xhigh', neverCut: true });

        const refused = await orch.steerLiveTurn('t1', 'redirect');
        expect(refused._unsafeUnwrapErr()).toBe('thinking');
        expect(steerFactory.lastProcess.steerPromptCalls).toEqual([]);
      });

      test('a process that refuses the steer is kept, and one with no open turn is not asked', async () => {
        await orch.startAgent(baseOpts());
        const proc = steerFactory.lastProcess;
        const steer = spyOn(proc, 'steerPrompt').mockRejectedValue(new Error('no'));
        expect((await orch.steerLiveTurn('t1', 'a'))._unsafeUnwrapErr()).toBe('unsupported');
        expect(proc.exited).toBe(false);

        proc.simulateMessage(result);
        expect((await orch.steerLiveTurn('t1', 'b'))._unsafeUnwrapErr()).toBe('no-live-turn');
        expect(steer).toHaveBeenCalledTimes(1);
        expect(orch.liveTurn('t1')).toBeNull();
      });

      test('replaceLive cuts the turn of a process that could take the prompt, and approves no plan', async () => {
        const plan = { permissionMode: 'plan' as const, sessionId: 's1' };
        await orch.startAgent(baseOpts(plan));
        const first = steerFactory.lastProcess;

        await orch.startAgent(baseOpts({ ...plan, model: 'haiku', replaceLive: true }));
        expect(first.exited).toBe(true);
        expect(first.sendPromptCalls).toEqual([]);
        expect(steerFactory.lastProcess.options.permissionMode).toBe('plan');
      });
    });

    test('non-steer follow-up warm-continues the live session via sendPrompt', async () => {
      await orch.startAgent(baseOpts({ steerable: true }));
      const proc = steerFactory.lastProcess;

      await orch.startAgent(baseOpts({ steerable: true, prompt: 'follow up' }));

      expect(proc.sendPromptCalls).toEqual(['follow up']);
      expect(proc.steerPromptCalls).toEqual([]);
      expect(steerFactory.lastProcess).toBe(proc);
    });

    // Turn N's result stayed recorded during turn N+1 on the same process: the
    // idle reaper killed a long, quiet turn, and a crash in it raised nothing.
    test.each([false, true])(
      'a turn on the live process is no longer idle after the last result (steer: %p)',
      async (steer) => {
        const POLICY: IdleReapPolicy = { defaultIdleMs: 10_000, claudeIdleMs: 10_000 };
        await orch.startAgent(baseOpts({ steerable: true }));
        steerFactory.lastProcess.simulateMessage({
          type: 'result',
          subtype: 'success',
          is_error: false,
          duration_ms: 0,
          num_turns: 1,
          total_cost_usd: 0,
          session_id: 'sess-reuse',
        });
        expect(orch.getIdleCandidates(Date.now() + 1_000_000, POLICY)).toContain('t1');

        await orch.startAgent(baseOpts({ steerable: true, steer, prompt: 'next turn' }));
        expect(orch.getIdleCandidates(Date.now() + 1_000_000, POLICY)).toEqual([]);
      },
    );

    test('regression: a secret delivered since the spawn respawns instead of reusing', async () => {
      // The live process keeps the environment and [PROJECT SECRETS] block it
      // was spawned with: a follow-up after a secret was saved must not reuse it.
      await orch.startAgent(baseOpts({ steerable: true }));
      const first = steerFactory.lastProcess;

      await orch.startAgent(baseOpts({ steerable: true, prompt: 'use it', secretsKey: 'k1' }));

      expect(first.sendPromptCalls).toEqual([]);
      expect(first.exited).toBe(true);
      expect(steerFactory.lastProcess).not.toBe(first);
    });

    test('regression: a plan-mode agent respawned for new secrets stays in plan mode', async () => {
      // No plan was approved: refreshing the secrets must not turn `plan` into
      // `acceptEdits` on the resume (that upgrade belongs to plan approval).
      await orch.startAgent(baseOpts({ steerable: true, permissionMode: 'plan', sessionId: 's1' }));
      const first = steerFactory.lastProcess;

      await orch.startAgent(
        baseOpts({
          steerable: true,
          permissionMode: 'plan',
          sessionId: 's1',
          prompt: 'keep planning',
          secretsKey: 'k1',
        }),
      );

      expect(first.exited).toBe(true);
      expect(steerFactory.lastProcess).not.toBe(first);
      expect(steerFactory.lastProcess.options.permissionMode).toBe('plan');
    });

    test.each([
      ['a tool denied since', { disallowedTools: ['Bash', 'Edit'] }],
      ['a tool no longer allowed', { allowedTools: ['Read'] }],
      ['another tool policy', { toolPolicy: 'orchestrator' as const }],
      ['an approved call', { approvedCall: { toolName: 'Bash', toolInput: 'ls' } }],
    ])('regression: %s respawns a live process, in its mode', async (_name, change) => {
      const limits = { allowedTools: ['Read', 'Bash'], disallowedTools: ['Edit'] };
      const plan = { steerable: true, permissionMode: 'plan' as const, sessionId: 's1' };
      await orch.startAgent(baseOpts({ ...plan, ...limits }));
      const first = steerFactory.lastProcess;

      await orch.startAgent(baseOpts({ ...plan, ...limits, ...change, prompt: 'next' }));

      expect(first.sendPromptCalls).toEqual([]);
      expect(first.exited).toBe(true);
      expect(steerFactory.lastProcess.options.permissionMode).toBe('plan');
    });

    test('the same tool lists in another order keep reusing the live process', async () => {
      await orch.startAgent(baseOpts({ steerable: true, allowedTools: ['Read', 'Bash'] }));
      const proc = steerFactory.lastProcess;
      await orch.startAgent(
        baseOpts({ steerable: true, allowedTools: ['Bash', 'Read'], prompt: 'again' }),
      );
      expect(proc.sendPromptCalls).toEqual(['again']);
    });

    test('the same delivered secrets keep reusing the live process', async () => {
      await orch.startAgent(baseOpts({ steerable: true, secretsKey: 'k1' }));
      const proc = steerFactory.lastProcess;

      await orch.startAgent(baseOpts({ steerable: true, prompt: 'again', secretsKey: 'k1' }));

      expect(proc.sendPromptCalls).toEqual(['again']);
      expect(steerFactory.lastProcess).toBe(proc);
    });

    test('incompatible options force a respawn instead of steering', async () => {
      await orch.startAgent(baseOpts({ steerable: true }));
      const first = steerFactory.lastProcess;

      // Switching model breaks the reuse-compatibility snapshot.
      await orch.startAgent(baseOpts({ steerable: true, steer: true, model: 'haiku' }));

      expect(first.steerPromptCalls).toEqual([]);
      expect(first.exited).toBe(true);
      expect(steerFactory.lastProcess).not.toBe(first);
    });
  });

  // ── wireProcessHandlers (via startAgent) ────────────────────

  describe('process event handling', () => {
    test('forwards messages to agent:message event', async () => {
      const messages: CLIMessage[] = [];
      orchestrator.on('agent:message', (_id, msg) => messages.push(msg));

      await orchestrator.startAgent(baseOpts());

      // Init message was already emitted by MockProcess.start()
      expect(messages.length).toBeGreaterThanOrEqual(1);
      expect(messages[0].type).toBe('system');
    });

    test('tracks result received and prevents unexpected-exit', async () => {
      const unexpectedExits: string[] = [];
      orchestrator.on('agent:unexpected-exit', (id) => unexpectedExits.push(id));

      await orchestrator.startAgent(baseOpts());
      const proc = factory.lastProcess;

      // Send result then exit
      proc.simulateMessage({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 5000,
        num_turns: 1,
        total_cost_usd: 0.01,
        session_id: 'sess-1',
      });
      proc.simulateExit(0);

      expect(unexpectedExits).toHaveLength(0);
    });

    test('a run restarted within the cleanup delay keeps its own result', async () => {
      const unexpectedExits: string[] = [];
      orchestrator.on('agent:unexpected-exit', (id) => unexpectedExits.push(id));
      const result: CLIMessage = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 1,
        num_turns: 1,
        total_cost_usd: 0,
        session_id: 'sess-1',
      };

      await orchestrator.startAgent(baseOpts());
      factory.lastProcess.simulateMessage(result);
      factory.lastProcess.simulateExit(0); // schedules the delayed cleanup

      // A second run for the same thread delivers its result before the first
      // run's cleanup fires, and exits after it.
      await orchestrator.startAgent(baseOpts());
      const second = factory.lastProcess;
      second.simulateMessage(result);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      second.simulateExit(0);

      expect(unexpectedExits).toHaveLength(0);
    });

    test('emits unexpected-exit when no result received', async () => {
      const unexpectedExits: { id: string; code: number | null }[] = [];
      orchestrator.on('agent:unexpected-exit', (id, code) => unexpectedExits.push({ id, code }));

      await orchestrator.startAgent(baseOpts());
      factory.lastProcess.simulateExit(1);

      expect(unexpectedExits).toHaveLength(1);
      expect(unexpectedExits[0]).toEqual({ id: 't1', code: 1 });
    });

    test('forwards errors to agent:error event', async () => {
      const errors: { id: string; err: Error }[] = [];
      orchestrator.on('agent:error', (id, err) => errors.push({ id, err }));

      await orchestrator.startAgent(baseOpts());
      factory.lastProcess.simulateError(new Error('boom'));

      expect(errors).toHaveLength(1);
      expect(errors[0].err.message).toBe('boom');
    });

    test('an error followed by its exit is one failure, not two', async () => {
      // A refused start (Claude Code too old for the model) emits `error`, then
      // `exit` with no result: the thread should get the error alone.
      const errors: Error[] = [];
      const unexpectedExits: string[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));
      orchestrator.on('agent:unexpected-exit', (id) => unexpectedExits.push(id));

      await orchestrator.startAgent(baseOpts());
      factory.lastProcess.simulateError(new Error('Claude Code 2.1.353 is too old'));
      factory.lastProcess.simulateExit(1);

      expect(errors.map((e) => e.message)).toEqual(['Claude Code 2.1.353 is too old']);
      expect(unexpectedExits).toEqual([]);
    });

    test('suppresses error after result received', async () => {
      const errors: Error[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));

      await orchestrator.startAgent(baseOpts());
      const proc = factory.lastProcess;

      proc.simulateMessage({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 1000,
        num_turns: 1,
        total_cost_usd: 0,
        session_id: 's',
      });
      proc.simulateError(new Error('late error'));

      expect(errors).toHaveLength(0);
    });

    test('suppresses result for manually stopped agent', async () => {
      const messages: CLIMessage[] = [];
      orchestrator.on('agent:message', (_id, msg) => {
        if (msg.type === 'result') messages.push(msg);
      });

      await orchestrator.startAgent(baseOpts());
      const proc = factory.lastProcess;

      await orchestrator.stopAgent('t1');

      // Result emitted after manual stop should be suppressed
      proc.simulateMessage({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 0,
        num_turns: 0,
        total_cost_usd: 0,
        session_id: 's',
      });

      expect(messages).toHaveLength(0);
    });

    test('manually stopped agent exit does not trigger unexpected-exit', async () => {
      const unexpectedExits: string[] = [];
      orchestrator.on('agent:unexpected-exit', (id) => unexpectedExits.push(id));

      await orchestrator.startAgent(baseOpts());
      const proc = factory.lastProcess;

      await orchestrator.stopAgent('t1');
      proc.simulateExit(null);

      expect(unexpectedExits).toHaveLength(0);
    });

    test('exit cleans up activeAgents', async () => {
      await orchestrator.startAgent(baseOpts());
      expect(orchestrator.isRunning('t1')).toBe(true);

      factory.lastProcess.simulateExit(0);
      expect(orchestrator.isRunning('t1')).toBe(false);
    });
  });

  // ── Resume with auto-retry ─────────────────────────────────

  describe('session resume', () => {
    test('prepends resume note to prompt', async () => {
      await orchestrator.startAgent(baseOpts({ sessionId: 'sess-old' }));

      expect(factory.lastProcess.options.prompt).toContain('[SYSTEM NOTE:');
      expect(factory.lastProcess.options.sessionId).toBe('sess-old');
    });

    // Regression: a slash command (/compact, /clear, …) must reach the SDK CLI
    // raw — with the command as the very first characters — or the CLI forwards
    // it to the model as literal text and never actually runs the command (so
    // /compact never compacts and the context-usage ring stays frozen). The
    // resume prefix (or systemPrefix) must NOT be prepended to it.
    test('does NOT prepend resume prefix to a slash command', async () => {
      await orchestrator.startAgent(
        baseOpts({
          sessionId: 'sess-old',
          prompt: '/compact',
          systemPrefix: '[PREVIEWABLE ASSETS]…',
        }),
      );

      expect(factory.lastProcess.options.prompt).toBe('/compact');
      expect(factory.lastProcess.options.prompt).not.toContain('[SYSTEM NOTE:');
      expect(factory.lastProcess.options.prompt).not.toContain('[PREVIEWABLE ASSETS]');
      expect(factory.lastProcess.options.sessionId).toBe('sess-old');
    });

    test('still prefixes a normal prompt that merely contains a slash', async () => {
      await orchestrator.startAgent(
        baseOpts({ sessionId: 'sess-old', prompt: 'please read /etc/hosts and summarize' }),
      );

      expect(factory.lastProcess.options.prompt).toContain('[SYSTEM NOTE:');
      expect(factory.lastProcess.options.prompt).toContain('please read /etc/hosts');
    });

    test('retries fresh when resume crashes without messages', async () => {
      // Use SilentMockProcess so start() doesn't emit any messages
      factory = createFactory(SilentMockProcess);
      orchestrator = new AgentOrchestrator(factory);

      const clearedSessions: string[] = [];
      orchestrator.on('agent:session-cleared', (id) => clearedSessions.push(id));

      await orchestrator.startAgent(baseOpts({ sessionId: 'stale-sess' }));
      const resumeProc = factory.lastProcess;

      // Resume process dies without any messages
      resumeProc.simulateExit(1);

      // Should have created a fresh process (2 total)
      expect(factory.processes).toHaveLength(2);
      expect(clearedSessions).toEqual(['t1']);

      // Fresh process should not have sessionId
      const freshProc = factory.processes[1];
      expect(freshProc.options.sessionId).toBeUndefined();
      expect(freshProc.started).toBe(true);
    });

    test('a resume that ends before any message restarts with recovered context when someone listens', async () => {
      // A launch error (Claude Code binary missing) or a stale session: retrying
      // fresh would send the latest message alone and lose the conversation.
      factory = createFactory(SilentMockProcess);
      orchestrator = new AgentOrchestrator(factory);
      const lost: string[] = [];
      const cleared: string[] = [];
      orchestrator.on('agent:resume-lost', (id) => lost.push(id));
      orchestrator.on('agent:session-cleared', (id) => cleared.push(id));

      await orchestrator.startAgent(baseOpts({ sessionId: 'good-sess' }));
      factory.lastProcess.simulateError(new Error('Claude Code native binary not found'));
      factory.lastProcess.simulateExit(0);

      expect(lost).toEqual(['t1']);
      expect(cleared).toEqual(['t1']);
      expect(factory.processes).toHaveLength(1);
    });

    test('emits agent:session-cleared when resume process reports session-invalidated', async () => {
      const clearedSessions: string[] = [];
      orchestrator.on('agent:session-cleared', (id) => clearedSessions.push(id));

      await orchestrator.startAgent(baseOpts({ sessionId: 'poisoned-sess' }));
      const proc = factory.lastProcess;

      proc.simulateSessionInvalidated();

      expect(clearedSessions).toEqual(['t1']);
    });

    test('does not retry when resume process produces messages', async () => {
      const clearedSessions: string[] = [];
      orchestrator.on('agent:session-cleared', (id) => clearedSessions.push(id));

      await orchestrator.startAgent(baseOpts({ sessionId: 'good-sess' }));
      const proc = factory.lastProcess;

      // Resume worked — got messages, then exit
      proc.simulateMessage({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 1000,
        num_turns: 1,
        total_cost_usd: 0.01,
        session_id: 'good-sess',
      });
      proc.simulateExit(0);

      // Should NOT retry — only 1 process created
      expect(factory.processes).toHaveLength(1);
      expect(clearedSessions).toHaveLength(0);
    });

    test('resume error before any message is suppressed (retry on exit)', async () => {
      // Use SilentMockProcess so start() doesn't emit messages
      factory = createFactory(SilentMockProcess);
      orchestrator = new AgentOrchestrator(factory);

      const errors: Error[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));

      await orchestrator.startAgent(baseOpts({ sessionId: 'bad-sess' }));
      const proc = factory.lastProcess;

      proc.simulateError(new Error('stale session'));

      // Error should be suppressed (not forwarded)
      expect(errors).toHaveLength(0);
    });

    const immediateErrorResult = {
      type: 'result' as const,
      subtype: 'error_during_execution' as const,
      is_error: true,
      duration_ms: 10,
      num_turns: 0,
      total_cost_usd: 0,
      session_id: 'foreign-sess',
    };

    test('a 0-turn resume failure hands the run to agent:resume-lost when someone listens', async () => {
      const errors: Error[] = [];
      const lost: string[] = [];
      const cleared: string[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));
      orchestrator.on('agent:resume-lost', (id) => lost.push(id));
      orchestrator.on('agent:session-cleared', (id) => cleared.push(id));

      await orchestrator.startAgent(baseOpts({ sessionId: 'foreign-sess' }));
      const proc = factory.lastProcess;
      proc.simulateMessage(immediateErrorResult);
      proc.simulateExit(1);

      expect(lost).toEqual(['t1']);
      expect(cleared).toEqual(['t1']);
      expect(errors).toHaveLength(0);
    });

    test('a 0-turn resume failure fails the run when nobody listens for resume-lost', async () => {
      const errors: Error[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));

      await orchestrator.startAgent(baseOpts({ sessionId: 'foreign-sess' }));
      const proc = factory.lastProcess;
      proc.simulateMessage(immediateErrorResult);
      proc.simulateExit(1);

      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('Session resume failed (0 turns)');
    });

    test('a resume error after messages, followed by its exit, is one failure', async () => {
      const errors: Error[] = [];
      const unexpectedExits: string[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));
      orchestrator.on('agent:unexpected-exit', (id) => unexpectedExits.push(id));

      await orchestrator.startAgent(baseOpts({ sessionId: 'sess-1' }));
      factory.lastProcess.simulateError(new Error('boom'));
      factory.lastProcess.simulateExit(1);

      expect(errors.map((e) => e.message)).toEqual(['boom']);
      expect(unexpectedExits).toEqual([]);
    });

    test('resume error after messages is forwarded', async () => {
      const errors: Error[] = [];
      orchestrator.on('agent:error', (_id, err) => errors.push(err));

      await orchestrator.startAgent(baseOpts({ sessionId: 'live-sess' }));
      const proc = factory.lastProcess;

      // Process already got messages via start() init
      proc.simulateError(new Error('real error'));

      expect(errors).toHaveLength(1);
      expect(errors[0].message).toBe('real error');
    });
  });

  // ── stopAgent ──────────────────────────────────────────────

  describe('stopAgent', () => {
    test('kills the process and emits agent:stopped', async () => {
      const stoppedEvents: string[] = [];
      orchestrator.on('agent:stopped', (id) => stoppedEvents.push(id));

      await orchestrator.startAgent(baseOpts());
      await orchestrator.stopAgent('t1');

      expect(factory.lastProcess.exited).toBe(true);
      expect(orchestrator.isRunning('t1')).toBe(false);
      expect(stoppedEvents).toEqual(['t1']);
    });

    test('a stop whose kill is slow does not forget the process a start put in its place', async () => {
      await orchestrator.startAgent(baseOpts());
      const first = factory.lastProcess;
      // Like Pi: kill() waits for the session's abort before the process ends.
      let release!: () => void;
      const slowKill = new Promise<void>((resolve) => (release = resolve));
      let kills = 0;
      first.kill = async () => {
        kills++;
        if (kills === 1) await slowKill;
        first.simulateExit(143);
      };

      const stopping = orchestrator.stopAgent('t1');
      await orchestrator.startAgent(baseOpts({ prompt: 'second' }));
      const second = factory.lastProcess;
      expect(second).not.toBe(first);

      release();
      await stopping;
      expect(orchestrator.isRunning('t1')).toBe(true);
      await orchestrator.stopAgent('t1');
      expect(second.exited).toBe(true);
    });

    // Both starts wait for the same kill; the later one must end the process the
    // earlier one spawned, or no Stop reaches it. Model:
    // formal/runtime/orch-overlapping-starts-fixed.tla.ts.
    test('two starts during the same kill leave no process untracked', async () => {
      await orchestrator.startAgent(baseOpts());
      const first = factory.lastProcess;
      let release!: () => void;
      const slowKill = new Promise<void>((resolve) => (release = resolve));
      first.kill = async () => {
        await slowKill;
        first.simulateExit(143);
      };

      const starts = [
        orchestrator.startAgent(baseOpts({ prompt: 'second' })),
        orchestrator.startAgent(baseOpts({ prompt: 'third' })),
      ];
      release();
      await Promise.all(starts);
      const alive = () =>
        factory.processes.filter((proc) => !proc.exited).map((p) => p.options.prompt);
      expect(alive()).toEqual(['third']);

      await orchestrator.stopAgent('t1');
      expect(alive()).toEqual([]);
    });

    test('a process that exits during its kill still reports agent:stopped', async () => {
      const stopped: string[] = [];
      orchestrator.on('agent:stopped', (id) => stopped.push(id));
      await orchestrator.startAgent(baseOpts());
      const proc = factory.lastProcess;
      // A real process reports its exit while kill() is still awaited.
      proc.kill = async () => proc.simulateExit(143);

      await orchestrator.stopAgent('t1');

      expect(stopped).toEqual(['t1']);
      expect(orchestrator.isRunning('t1')).toBe(false);
    });

    test('emits agent:stopped even when no active process', async () => {
      const stoppedEvents: string[] = [];
      orchestrator.on('agent:stopped', (id) => stoppedEvents.push(id));

      await orchestrator.stopAgent('nonexistent');

      expect(stoppedEvents).toEqual(['nonexistent']);
    });
  });

  // ── cleanupThread ──────────────────────────────────────────

  describe('cleanupThread', () => {
    test('removes all state for a thread', async () => {
      await orchestrator.startAgent(baseOpts());
      expect(orchestrator.isRunning('t1')).toBe(true);

      orchestrator.cleanupThread('t1');

      expect(orchestrator.isRunning('t1')).toBe(false);
    });

    test('is safe to call on unknown thread', () => {
      // Should not throw
      orchestrator.cleanupThread('nonexistent');
    });
  });

  // ── stopAll ────────────────────────────────────────────────

  describe('stopAll', () => {
    test('kills all active agents', async () => {
      await orchestrator.startAgent(baseOpts({ threadId: 't1' }));
      await orchestrator.startAgent(baseOpts({ threadId: 't2' }));

      expect(orchestrator.isRunning('t1')).toBe(true);
      expect(orchestrator.isRunning('t2')).toBe(true);

      await orchestrator.stopAll();

      expect(orchestrator.isRunning('t1')).toBe(false);
      expect(orchestrator.isRunning('t2')).toBe(false);
    });

    test('does nothing when no agents are running', async () => {
      expect(await orchestrator.stopAll()).toEqual([]);
    });

    test('a process that exits while being killed is not an unexpected exit', async () => {
      const unexpectedExits: string[] = [];
      const errors: string[] = [];
      orchestrator.on('agent:unexpected-exit', (id) => unexpectedExits.push(id));
      orchestrator.on('agent:error', (id) => errors.push(id));

      await orchestrator.startAgent(baseOpts({ threadId: 't1' }));
      const proc = factory.lastProcess;
      // A real process reports its exit while kill() is still awaited.
      proc.kill = async () => proc.simulateExit(143);

      const stopped = await orchestrator.stopAll();

      expect(stopped).toEqual(['t1']);
      expect(unexpectedExits).toEqual([]);
      expect(errors).toEqual([]);
    });
  });

  // ── Multi-provider ─────────────────────────────────────────

  describe('multi-provider support', () => {
    test('resolves Gemini model ID correctly', async () => {
      await orchestrator.startAgent(
        baseOpts({
          provider: 'gemini',
          model: 'gemini-3-flash-preview',
        }),
      );

      expect(factory.lastProcess.options.model).toBe('gemini-3-flash-preview');
      expect(factory.lastProcess.options.provider).toBe('gemini');
    });

    test('resolves Codex model ID correctly', async () => {
      await orchestrator.startAgent(
        baseOpts({
          provider: 'codex',
          model: 'gpt-5.4',
        }),
      );

      expect(factory.lastProcess.options.model).toBe('gpt-5.4');
      expect(factory.lastProcess.options.provider).toBe('codex');
    });

    test('Gemini has no permission mode', async () => {
      await orchestrator.startAgent(
        baseOpts({
          provider: 'gemini',
          model: 'gemini-2.5-flash',
        }),
      );

      expect(factory.lastProcess.options.permissionMode).toBeUndefined();
    });

    test('uses provider-specific default tools', async () => {
      await orchestrator.startAgent(
        baseOpts({
          provider: 'gemini',
          model: 'gemini-2.5-flash',
        }),
      );

      // Gemini has no default tools (managed by ACP)
      expect(factory.lastProcess.options.allowedTools).toEqual([]);
    });
  });

  // ── Idle reaping ───────────────────────────────────────────────

  describe('idle reaping', () => {
    const POLICY: IdleReapPolicy = { defaultIdleMs: 10_000, claudeIdleMs: 0 };
    const result = (): CLIMessage => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 0,
      num_turns: 1,
      total_cost_usd: 0,
      session_id: 'sess-idle',
    });

    test('3.1 reaps an idle, turn-terminal non-claude agent past the window', async () => {
      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      factory.lastProcess.simulateMessage(result());

      expect(orchestrator.getIdleCandidates(Date.now() + 10_001, POLICY)).toContain('t1');

      const proc = factory.lastProcess;
      await orchestrator.reapIdleAgent('t1');
      expect(proc.exited).toBe(true);
      expect(orchestrator.isRunning('t1')).toBe(false);
    });

    test('3.2 never reaps a mid-turn agent (no terminal result)', async () => {
      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      factory.lastProcess.simulateMessage({
        type: 'assistant',
        message: { id: 'msg-mid-turn', content: [] },
      });

      expect(orchestrator.getIdleCandidates(Date.now() + 1_000_000, POLICY)).toEqual([]);
    });

    test('3.3 never reaps an agent awaiting a permission decision (no result)', async () => {
      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      // Turn paused on a permission prompt → no result emitted, so not terminal.
      expect(orchestrator.getIdleCandidates(Date.now() + 1_000_000, POLICY)).toEqual([]);
    });

    test('3.4 claude with a disabled window is not reaped; codex is', async () => {
      await orchestrator.startAgent(baseOpts({ threadId: 'tc', provider: 'claude' }));
      const pc = factory.lastProcess;
      pc.simulateMessage(result());

      await orchestrator.startAgent(
        baseOpts({ threadId: 'tx', provider: 'codex', model: 'gpt-5.5' }),
      );
      const px = factory.lastProcess;
      px.simulateMessage(result());

      const candidates = orchestrator.getIdleCandidates(Date.now() + 10_001, POLICY);
      expect(candidates).toContain('tx');
      expect(candidates).not.toContain('tc');
    });

    test('3.5 adopted process is seeded as active and not reaped immediately', async () => {
      const proc = new MockProcess(baseOpts({ provider: 'codex' }));
      orchestrator.adoptProcess('t-adopt', proc);
      proc.simulateMessage(result());

      // Checked 1s later against a 10-min window → still fresh, not a candidate.
      expect(
        orchestrator.getIdleCandidates(Date.now() + 1_000, {
          defaultIdleMs: 600_000,
          claudeIdleMs: 0,
        }),
      ).toEqual([]);
    });

    test('3.6 preserves idle reaper state across extraction and adoption', async () => {
      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      factory.lastProcess.simulateMessage(result());

      const snapshot = orchestrator.extractActiveAgentSnapshot();
      const adopted = new AgentOrchestrator(factory);
      adopted.adoptProcess('t1', snapshot.agents.get('t1')!, {
        resultReceived: snapshot.resultReceived.has('t1'),
        lastActivityAt: snapshot.lastActivityAt.get('t1'),
        lastOptions: snapshot.lastOptions.get('t1'),
      });

      expect(adopted.getIdleCandidates(Date.now() + 10_001, POLICY)).toContain('t1');
    });

    test('3.7 reap is non-destructive and distinguishable from a stop', async () => {
      const events: Array<[string, unknown[]]> = [];
      orchestrator.on('agent:reaped', (...a) => events.push(['reaped', a]));
      orchestrator.on('agent:stopped', (...a) => events.push(['stopped', a]));
      orchestrator.on('agent:session-cleared', (...a) => events.push(['cleared', a]));

      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      factory.lastProcess.simulateMessage(result());

      await orchestrator.reapIdleAgent('t1');

      const kinds = events.map((e) => e[0]);
      expect(kinds).toContain('reaped');
      expect(kinds).not.toContain('stopped');
      expect(kinds).not.toContain('cleared');

      // Payload is (threadId, provider, idleMs).
      const reaped = events.find((e) => e[0] === 'reaped')!;
      expect(reaped[1][0]).toBe('t1');
      expect(reaped[1][1]).toBe('codex');
      expect(typeof reaped[1][2]).toBe('number');
    });

    test('the window is exact, and only the end of a turn opens it', async () => {
      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      const proc = factory.lastProcess;
      proc.simulateMessage(result());
      const { lastActivityAt } = orchestrator.extractActiveAgentSnapshot();
      const at = lastActivityAt.get('t1') ?? 0;
      orchestrator.adoptProcess('t1', proc, { resultReceived: true, lastActivityAt: at });
      expect(orchestrator.getIdleCandidates(at + 10_000, POLICY)).toEqual([]);
      expect(orchestrator.getIdleCandidates(at + 10_001, POLICY)).toEqual(['t1']);
      proc.simulateMessage({ type: 'assistant', message: { id: 'm', content: [] } });
      expect(orchestrator.getIdleCandidates(at + 10_000, POLICY)).toEqual([]);
    });

    // The runner answers agent:reaped by revoking the thread's MCP token, which by then is
    // the new agent's.
    test('a start that overtakes a slow reap is not reported as reaped', async () => {
      const reaped: string[] = [];
      orchestrator.on('agent:reaped', (threadId: string) => reaped.push(threadId));
      await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
      const first = factory.lastProcess;
      first.simulateMessage(result());
      let release!: () => void;
      const slowKill = new Promise<void>((resolve) => (release = resolve));
      let kills = 0;
      first.kill = async () => {
        kills++;
        if (kills === 1) await slowKill;
        first.simulateExit(143);
      };

      const reaping = orchestrator.reapIdleAgent('t1');
      await orchestrator.startAgent(
        baseOpts({ provider: 'codex', model: 'gpt-5.5', prompt: 'next' }),
      );
      expect(factory.lastProcess).not.toBe(first);
      release();
      await reaping;

      expect(orchestrator.isRunning('t1')).toBe(true);
      expect(reaped).toEqual([]);
    });

    test('a start still waiting for the same kill, and a Stop, take the process from the reap', async () => {
      const events: string[] = [];
      orchestrator.on('agent:reaped', () => events.push('reaped'));
      orchestrator.on('agent:stopped', () => events.push('stopped'));
      for (const takeOver of ['start', 'stop']) {
        events.length = 0;
        await orchestrator.startAgent(baseOpts({ provider: 'codex', model: 'gpt-5.5' }));
        const first = factory.lastProcess;
        first.simulateMessage(result());
        const sent: string[] = [];
        Object.assign(first, { sendPrompt: async (prompt: string) => sent.push(prompt) });
        let release!: () => void;
        const killed = new Promise<void>((resolve) => (release = resolve));
        first.kill = () => killed;

        const reaping = orchestrator.reapIdleAgent('t1');
        const taking =
          takeOver === 'start'
            ? orchestrator.startAgent(
                baseOpts({ provider: 'codex', model: 'gpt-5.5', prompt: 'next' }),
              )
            : orchestrator.stopAgent('t1');
        first.simulateExit(143);
        release();
        await Promise.all([reaping, taking]);

        // A process on its way out takes no prompt.
        expect(sent).toEqual([]);
        expect(events).toEqual(takeOver === 'start' ? [] : ['stopped']);
        expect(orchestrator.isRunning('t1')).toBe(takeOver === 'start');
      }
    });
  });

  describe('what only the live process may answer', () => {
    const live = () => {
      const calls: unknown[][] = [];
      const proc = Object.assign(factory.lastProcess, {
        respondToPermission: async (...args: unknown[]) => calls.push(args) > 0,
        getPendingPermission: (id: string) => (id === 'r1' ? { toolName: 'Bash' } : undefined),
        stopBackgroundTask: async (...args: unknown[]) => calls.push(args) > 0,
      });
      return { proc, calls };
    };

    test('a decision, a pending request and a task stop reach it', async () => {
      await orchestrator.startAgent(baseOpts());
      const { calls } = live();
      expect(await orchestrator.respondToPermission('t1', 'r1', 'allow')).toBe(true);
      expect(orchestrator.getPendingPermission('t1', 'r1')).toEqual({ toolName: 'Bash' });
      expect(await orchestrator.stopBackgroundTask('t1', 'task')).toBe(true);
      expect(calls).toEqual([['r1', 'allow'], ['task']]);
    });

    test('an ended process, one that cannot answer and another thread get nothing', async () => {
      const nothing = async (threadId: string) => {
        expect(await orchestrator.respondToPermission(threadId, 'r1', 'allow')).toBe(false);
        expect(orchestrator.getPendingPermission(threadId, 'r1')).toBeUndefined();
        expect(await orchestrator.stopBackgroundTask(threadId, 'task')).toBe(false);
      };
      await orchestrator.startAgent(baseOpts());
      await nothing('t1');
      const { proc, calls } = live();
      await nothing('t2');
      // Ended, and its exit not reported yet.
      await proc.kill();
      await nothing('t1');
      expect(calls).toEqual([]);
    });
  });

  describe('a process handed to another orchestrator', () => {
    test('the earlier one reports nothing more of it, and the new one reports all', async () => {
      await orchestrator.startAgent(baseOpts());
      const proc = factory.lastProcess;
      const seen: string[] = [];
      for (const event of ['agent:message', 'agent:unexpected-exit']) {
        orchestrator.on(event, () => seen.push(`old ${event}`));
      }
      const { agents } = orchestrator.extractActiveAgentSnapshot();
      expect([...agents.keys()]).toEqual(['t1']);
      expect(orchestrator.isRunning('t1')).toBe(false);

      const next = new AgentOrchestrator(factory);
      for (const event of ['agent:message', 'agent:unexpected-exit']) {
        next.on(event, () => seen.push(`new ${event}`));
      }
      next.adoptProcess('t1', proc);
      proc.simulateMessage({ type: 'assistant', message: { id: 'm', content: [] } });
      proc.simulateExit(1);
      expect(seen).toEqual(['new agent:message', 'new agent:unexpected-exit']);
      expect(next.isRunning('t1')).toBe(false);
    });
  });

  describe('a resumed session that fails at once', () => {
    const failed = (num_turns: number | undefined): CLIMessage => ({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      duration_ms: 0,
      // SAFETY: a CLI that fails before its first turn may leave the count out.
      num_turns: num_turns as number,
      total_cost_usd: 0,
      session_id: 's',
    });

    test.each([
      [0, true],
      [undefined, true],
      [1, false],
    ])('after %p turns: starts again with the conversation: %p', async (turns, lost) => {
      const events: string[] = [];
      orchestrator.on('agent:resume-lost', () => events.push('lost'));
      orchestrator.on('agent:message', (_id: string, msg: CLIMessage) => {
        if (msg.type === 'result') events.push('result');
      });
      await orchestrator.startAgent(baseOpts({ sessionId: 's' }));
      factory.lastProcess.simulateMessage(failed(turns));
      factory.lastProcess.simulateExit(1);
      expect(events).toEqual([lost ? 'lost' : 'result']);
    });

    test('progress before the session answers is not an answer', async () => {
      const silent = createFactory(SilentMockProcess);
      const resumed = new AgentOrchestrator(silent);
      const lost: string[] = [];
      resumed.on('agent:resume-lost', (threadId: string) => lost.push(threadId));
      await resumed.startAgent(baseOpts({ sessionId: 's' }));
      // SAFETY: only the type of a start-progress message is read here.
      silent.lastProcess.simulateMessage({ type: 'startup' } as CLIMessage);
      silent.lastProcess.simulateExit(1);
      expect(lost).toEqual(['t1']);
    });

    test('a fresh start that cannot launch either is an error, and nothing runs', async () => {
      const silent = createFactory(SilentMockProcess);
      const resumed = new AgentOrchestrator(silent);
      const errors: string[] = [];
      resumed.on('agent:error', (_id: string, error: Error) => errors.push(error.message));
      await resumed.startAgent(baseOpts({ sessionId: 's' }));
      const first = silent.lastProcess;
      const start = spyOn(SilentMockProcess.prototype, 'start').mockImplementation(() => {
        throw new Error('no executable');
      });
      first.simulateExit(1);
      start.mockRestore();
      expect(errors).toEqual(['no executable']);
      expect(resumed.isRunning('t1')).toBe(false);
    });
  });
});
