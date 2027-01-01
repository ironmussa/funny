import { afterEach, describe, test, expect, beforeEach, vi, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  offeredThreadModels,
  type OfferedThreadModel,
} from '@funny/shared/contracts/agent-thread-models';
import { okAsync, errAsync } from 'neverthrow';

const {
  getThread,
  getProject,
  createAndStartThread,
  remoteSearchThreads,
  spawnJob,
  stopThreadJob,
} = (() => ({
  getThread: vi.fn(),
  getProject: vi.fn(),
  createAndStartThread: vi.fn(),
  remoteSearchThreads: vi.fn(),
  spawnJob: vi.fn(),
  stopThreadJob: vi.fn(),
}))();

mock.module('../../services/thread-manager.js', () => ({ getThread }));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ threads: { getThread }, projects: { getProject } }),
}));
mock.module('../../services/thread-service/create.js', () => ({ createAndStartThread }));
mock.module('../../services/remote-thread-data-client.js', () => ({ remoteSearchThreads }));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// These are imported at module load but only used by the other tools; stub them
// so the import graph stays light and isolated.
mock.module('../../services/agent-job-manager.js', () => ({
  spawnJob,
  stopThreadJob,
  threadHasHoldingJob: unmockedExport,
  jobWrapper: unmockedExport,
  jobShell: unmockedExport,
  deriveStatus: unmockedExport,
  cancelJob: unmockedExport,
  cancelThreadJobs: unmockedExport,
  readJobLog: unmockedExport,
  startAgentJobs: unmockedExport,
  stopAgentJobs: unmockedExport,
}));
mock.module('../../services/agent-watcher-manager.js', () => ({ createOrReschedule: vi.fn() }));

import { toolPolicyDenial } from '@funny/shared/tool-policy';

import { funnyInstructions, watchToolDefinitions } from '../../services/agent-watch-tool.js';
import { unmockedExport } from '../helpers/unmocked-export.js';

const PARENT_THREAD = 'parent-thread-1';
const USER = 'user-abc';

function toolNamed(name: string) {
  const t = watchToolDefinitions({ threadId: PARENT_THREAD, userId: USER }).find(
    (x) => x.name === name,
  );
  if (!t) throw new Error(`${name} tool not registered`);
  return {
    /** Runs the tool; image blocks read as empty text (these tools only answer text). */
    handler: async (args: Record<string, unknown>) => {
      const result = await t.run(args, undefined);
      return {
        isError: result.isError,
        content: result.content.map((block) => ({ text: block.type === 'text' ? block.text : '' })),
      };
    },
  };
}

const spawnTool = () => toolNamed('funny_spawn_thread');
const searchTool = () => toolNamed('funny_search_threads');

beforeEach(() => {
  getThread.mockReset();
  getProject.mockReset();
  createAndStartThread.mockReset();
  remoteSearchThreads.mockReset();
  spawnJob.mockReset();
  stopThreadJob.mockReset();
  createAndStartThread.mockReturnValue(okAsync({ id: 'child-1' }));
});

describe('funny_spawn_thread', () => {
  test('inherits projectId from the parent and userId from the closure — never from args', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: 'proj-9', isScratch: 0 });

    const res = await spawnTool().handler({ title: 'Subtask', prompt: 'do the thing' });

    expect(getThread).toHaveBeenCalledWith(PARENT_THREAD);
    expect(createAndStartThread).toHaveBeenCalledTimes(1);
    const params = createAndStartThread.mock.calls[0][0];
    // Security boundary: userId comes from the spawn binding, projectId from the
    // parent row — the model cannot redirect a spawn to another user/project.
    expect(params.userId).toBe(USER);
    expect(params.projectId).toBe('proj-9');
    expect(params.parentThreadId).toBe(PARENT_THREAD);
    expect(params.isScratch).toBe(false);
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain('child-1');
  });

  test('defaults to local mode (parent branch, no new branch) for a normal thread', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: 'proj-9', isScratch: 0 });

    await spawnTool().handler({ title: 'T', prompt: 'p' });

    expect(createAndStartThread.mock.calls[0][0].mode).toBe('local');
  });

  test('honors mode:"worktree" when explicitly requested on a normal thread', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: 'proj-9', isScratch: 0 });

    await spawnTool().handler({ title: 'T', prompt: 'p', mode: 'worktree' });

    expect(createAndStartThread.mock.calls[0][0].mode).toBe('worktree');
  });

  test('forces local mode and scratch for a scratch parent (no git/worktree)', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: null, isScratch: 1 });

    await spawnTool().handler({ title: 'T', prompt: 'p', mode: 'worktree' });

    const params = createAndStartThread.mock.calls[0][0];
    expect(params.mode).toBe('local');
    expect(params.isScratch).toBe(true);
    expect(params.projectId).toBeNull();
  });

  test('errors when the parent thread is missing', async () => {
    getThread.mockResolvedValue(undefined);

    const res = await spawnTool().handler({ title: 'T', prompt: 'p' });

    expect(res.isError).toBe(true);
    expect(createAndStartThread).not.toHaveBeenCalled();
  });

  test('errors when a non-scratch parent has no project', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: null, isScratch: 0 });

    const res = await spawnTool().handler({ title: 'T', prompt: 'p' });

    expect(res.isError).toBe(true);
    expect(createAndStartThread).not.toHaveBeenCalled();
  });

  test('surfaces a creation failure as a tool error instead of throwing', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: 'proj-9', isScratch: 0 });
    createAndStartThread.mockReturnValue(errAsync({ message: 'boom' }));

    const res = await spawnTool().handler({ title: 'T', prompt: 'p' });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('boom');
  });
});

describe('funny_search_threads', () => {
  test('errors (without hitting the server) when no filter is provided', async () => {
    const res = await searchTool().handler({});

    expect(res.isError).toBe(true);
    expect(remoteSearchThreads).not.toHaveBeenCalled();
  });

  test('forwards filters and formats matches with thread/role/snippet', async () => {
    remoteSearchThreads.mockResolvedValue([
      {
        threadId: 'th-1',
        threadTitle: 'Pipeline work',
        messageId: 'm-1',
        role: 'user',
        author: 'argenis',
        timestamp: '2026-06-10T12:00:00Z',
        snippet: '…detect faces at native res…',
      },
    ]);

    const res = await searchTool().handler({
      query: 'faces',
      author: 'argenis',
      since: '2026-06-01T00:00:00Z',
    });

    expect(remoteSearchThreads).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'faces',
        author: 'argenis',
        since: '2026-06-01T00:00:00Z',
      }),
    );
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain('Found 1 matching message');
    expect(res.content[0].text).toContain('Pipeline work');
    expect(res.content[0].text).toContain('th-1');
    // The link the chat shows as a chip that opens the thread.
    expect(res.content[0].text).toContain('link /threads?thread=th-1');
    expect(res.content[0].text).toContain('detect faces');
  });

  test('reports cleanly when there are no matches', async () => {
    remoteSearchThreads.mockResolvedValue([]);

    const res = await searchTool().handler({ query: 'nonexistent' });

    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain('No matching messages');
  });
});

describe('funny_run_command', () => {
  const launched = { id: 'job-1', label: 'deploy', pid: 42, logPath: '/jobs/job-1/log' };
  let project: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'funny-run-command-'));
    getThread.mockResolvedValue({ id: PARENT_THREAD, userId: USER, projectId: 'p1' });
    getProject.mockResolvedValue({ id: 'p1', path: project });
    spawnJob.mockResolvedValue(launched);
  });

  afterEach(() => rmSync(project, { recursive: true, force: true }));

  /** The directory the command was launched in. */
  async function launchedIn(cwd?: string): Promise<unknown> {
    const res = await toolNamed('funny_run_command').handler({ command: 'npm run dev', cwd });
    expect(res.isError).toBeFalsy();
    return spawnJob.mock.calls[0][0].cwd;
  }

  test("regression: runs in the thread's directory when no cwd is given", async () => {
    // It ran in the runner's own: `npm run dev` there started a second funny
    // runner, which killed the user's.
    expect(await launchedIn()).toBe(project);
  });

  test("runs in the worktree of a worktree thread, not in the project's checkout", async () => {
    const worktreePath = join(project, 'wt');
    mkdirSync(worktreePath);
    getThread.mockResolvedValue({
      id: PARENT_THREAD,
      userId: USER,
      projectId: 'p1',
      mode: 'worktree',
      worktreePath,
    });
    expect(await launchedIn()).toBe(worktreePath);
  });

  test("takes a relative cwd from the thread's directory, and an absolute one as it is", async () => {
    mkdirSync(join(project, 'game'));
    expect(await launchedIn('game')).toBe(join(project, 'game'));
    spawnJob.mockClear();
    expect(await launchedIn(tmpdir())).toBe(tmpdir());
  });

  test('launches nothing when the directory does not exist', async () => {
    const res = await toolNamed('funny_run_command').handler({ command: 'make', cwd: 'gone' });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(join(project, 'gone'));
    expect(res.content[0].text).toContain('Nothing was launched');
    expect(spawnJob).not.toHaveBeenCalled();
  });

  test("launches nothing when the thread's directory cannot be resolved", async () => {
    getProject.mockResolvedValue(null);

    const res = await toolNamed('funny_run_command').handler({ command: 'make' });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('Could not resolve the thread working directory');
    expect(spawnJob).not.toHaveBeenCalled();
  });

  test('is listed whatever the provider: the context carries none', () => {
    const names = watchToolDefinitions({ threadId: PARENT_THREAD, userId: USER }).map(
      (tool) => tool.name,
    );
    expect(names).toContain('funny_run_command');
    expect(names).toContain('funny_stop_command');
  });

  test('passes only the report settings the agent gave, so the rest keep their defaults', async () => {
    const res = await toolNamed('funny_run_command').handler({
      command: 'sd apply b.yaml',
      label: 'deploy',
      wakeOnOutput: 'error|retry',
    });

    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain('sooner if it needs a decision');
    expect(spawnJob).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: PARENT_THREAD,
        userId: USER,
        command: 'sd apply b.yaml',
        checkIn: { pattern: 'error|retry' },
      }),
    );
  });

  test('gives the agent no log path to poll: funny wakes it with the output', async () => {
    const res = await toolNamed('funny_run_command').handler({ command: 'make' });

    expect(res.content[0].text).toContain('(id job-1,');
    expect(res.content[0].text).not.toContain(launched.logPath);
    expect(res.content[0].text).toContain('Do not sleep, poll or read its log');
  });

  test('refuses an expression that does not compile, and launches nothing', async () => {
    const res = await toolNamed('funny_run_command').handler({
      command: 'make',
      wakeOnOutput: '(',
    });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('not a valid regular expression');
    expect(spawnJob).not.toHaveBeenCalled();
  });
});

describe('funny_stop_command', () => {
  test('stops a job of this thread, with the thread and user of the grant', async () => {
    stopThreadJob.mockResolvedValue('cancelled');

    const res = await toolNamed('funny_stop_command').handler({ commandId: 'job-1' });

    expect(stopThreadJob).toHaveBeenCalledWith('job-1', PARENT_THREAD, USER);
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toBe('Stopped command job-1.');
  });

  test('says how a job that had already ended did so', async () => {
    stopThreadJob.mockResolvedValue('failed');

    const res = await toolNamed('funny_stop_command').handler({ commandId: 'job-1' });

    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain('had already ended (failed)');
  });

  test('is an error for a job the thread does not have', async () => {
    stopThreadJob.mockResolvedValue(null);

    const res = await toolNamed('funny_stop_command').handler({ commandId: 'other' });

    expect(res.isError).toBe(true);
  });
});

describe('funny_run_checks registration', () => {
  test('is on the funny server for every provider, and its instructions point agents at it', async () => {
    const { FUNNY_MCP_SERVER } = await import('../../services/agent-watch-tool.js');
    const names = watchToolDefinitions({ threadId: PARENT_THREAD, userId: USER }).map(
      (tool) => tool.name,
    );
    expect(names).toContain('funny_run_checks');
    expect(FUNNY_MCP_SERVER.alwaysLoad).toBe(true);
    expect(FUNNY_MCP_SERVER.instructions).toBe(funnyInstructions);
    expect(funnyInstructions({ threadId: PARENT_THREAD, userId: USER })).toContain(
      'mcp__funny__funny_run_checks instead of Bash',
    );
  });
});

describe('the funny server instructions', () => {
  const base = { threadId: PARENT_THREAD, userId: USER };

  // Claude Code cuts a server's instructions near 2,000 characters: the longest
  // variants (every tool listed) must fit with room to spare.
  test('fit under 1,500 characters with every tool listed', () => {
    expect(funnyInstructions(base).length).toBeLessThan(1500);
  });

  test('name only the tools the thread is listed', () => {
    const hidden = funnyInstructions({
      ...base,
      scheduledWakes: false,
      factoryTools: false,
      automationTools: false,
    });
    expect(hidden).not.toMatch(/factory|automation|funny_watch/);

    const listed = funnyInstructions(base);
    for (const name of [
      'funny_watch',
      'funny_run_command,',
      'funny_factory_',
      'funny_automation_',
    ]) {
      expect(listed).toContain(name);
    }
  });

  test('funny_spawn_thread is listed unless the thread may not start others', () => {
    const listed = (ctx: Parameters<typeof watchToolDefinitions>[0]) =>
      watchToolDefinitions(ctx).map((tool) => tool.name);
    expect(listed(base)).toContain('funny_spawn_thread');
    expect(listed({ ...base, spawnTool: false })).not.toContain('funny_spawn_thread');
    expect(listed({ ...base, spawnTool: false })).toContain('funny_read_thread');
  });

  // openspec agent-tool-policy: what an orchestrator's grant lists.
  describe('for an orchestrator (commandTools, automationTools and secretRequests off)', () => {
    const orchestrator = {
      ...base,
      commandTools: false,
      automationTools: false,
      secretRequests: false,
      secretDeletion: false,
    };

    test('lists the thread, watcher and factory tools, and nothing the policy refuses', () => {
      const names = watchToolDefinitions(orchestrator).map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'funny_spawn_thread',
          'funny_read_thread',
          'funny_thread_changes',
          'funny_search_threads',
          'funny_send_to_thread',
          'funny_thread_set_stage',
          'funny_remove_queued_message',
          'funny_watch',
          'funny_factory_runs',
          'funny_list_secrets',
          'funny_settings_get',
        ]),
      );
      for (const name of names) {
        expect(`${name}: ${toolPolicyDenial('orchestrator', `mcp__funny__${name}`)}`).toBe(
          `${name}: null`,
        );
      }
      for (const refused of [
        'funny_run_command',
        'funny_stop_command',
        'funny_run_checks',
        'funny_move_to_worktree',
        'funny_request_secret',
        'funny_delete_secret',
        'funny_automation_create',
      ]) {
        expect(names).not.toContain(refused);
      }
    });

    test('a default thread still lists the command tools', () => {
      const names = watchToolDefinitions(base).map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining(['funny_run_command', 'funny_run_checks', 'funny_move_to_worktree']),
      );
    });

    test('its instructions name no tool it is not listed', () => {
      const text = funnyInstructions(orchestrator);
      expect(text).not.toMatch(
        /funny_run_command|funny_run_checks|funny_move_to_worktree|funny_request_secret|funny_automation/,
      );
      expect(text).toContain('funny_read_thread');
    });
  });

  test('keep the rules no tool description carries', () => {
    const text = funnyInstructions(base);
    expect(text).toContain("Message from your owner's thread");
    expect(text).toContain('funny_read_thread, never in the');
    expect(text).toContain('instead of running `git worktree add`');
    expect(text).toContain('mermaid');
    expect(text).toContain('schedules nothing');
    // An emulator launched as a command held its thread's follow-ups for an hour.
    expect(text).toContain('service: true');
  });
});

describe('the model of funny_spawn_thread', () => {
  const modelOf = (spawnModels?: OfferedThreadModel[]) =>
    watchToolDefinitions({ threadId: PARENT_THREAD, userId: 'u1', spawnModels }).find(
      (tool) => tool.name === 'funny_spawn_thread',
    )!.schema.model;

  test('offers what the owner chose, with their notes, and nothing else', () => {
    const model = modelOf(
      offeredThreadModels([
        { provider: 'claude', model: 'haiku-5.5', effort: 'low', note: 'simple tasks' },
      ]),
    );
    expect(model.description).toContain(
      'claude:haiku-5.5:low (Claude Haiku 5.5, low thinking): simple tasks',
    );
    expect(model.safeParse('claude:haiku-5.5:low').success).toBe(true);
    expect(model.safeParse('claude:opus-5.6').success).toBe(false);
  });

  test('by default offers current models, never the old bare names', () => {
    expect(modelOf().safeParse('claude:sonnet-5.6').success).toBe(true);
    expect(modelOf().safeParse('sonnet').success).toBe(false);
  });

  test('the child gets the provider, model and thinking level of the entry; an unknown one starts nothing', async () => {
    getThread.mockResolvedValue({ id: PARENT_THREAD, projectId: 'proj-9', isScratch: 0 });
    const tool = watchToolDefinitions({
      threadId: PARENT_THREAD,
      userId: 'u1',
      spawnModels: offeredThreadModels([
        { provider: 'codex', model: 'gpt-5.6-sol', effort: 'high', note: '' },
      ]),
    }).find(({ name }) => name === 'funny_spawn_thread')!;
    const refused = await tool.run(
      { title: 'T', prompt: 'p', model: 'claude:opus-5.6' },
      undefined,
    );
    expect(refused.isError).toBe(true);
    expect(createAndStartThread).not.toHaveBeenCalled();
    await tool.run({ title: 'T', prompt: 'p', model: 'codex:gpt-5.6-sol:high' }, undefined);
    expect(createAndStartThread.mock.calls[0][0]).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.6-sol',
      effort: 'high',
    });
  });

  test('has no argument when the owner offers none', () => {
    expect(modelOf([])).toBeUndefined();
  });
});
