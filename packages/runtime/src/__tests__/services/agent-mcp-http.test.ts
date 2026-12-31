/**
 * funny's own MCP servers reach every agent the same way: loopback HTTP with
 * the thread's token. `funny` stays always-loaded; one token opens both
 * servers; unknown servers and foreign tokens are refused.
 */

import { afterAll, describe, expect, test, vi, mock } from 'bun:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/service-registry.js', () => ({ getServices: vi.fn() }));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: vi.fn() } }));
mock.module('../../services/agent-job-manager.js', () => ({
  spawnJob: vi.fn(),
  threadHasHoldingJob: unmockedExport,
  jobWrapper: unmockedExport,
  jobShell: unmockedExport,
  deriveStatus: unmockedExport,
  cancelJob: unmockedExport,
  cancelThreadJobs: unmockedExport,
  stopThreadJob: unmockedExport,
  readJobLog: unmockedExport,
  startAgentJobs: unmockedExport,
  stopAgentJobs: unmockedExport,
}));
mock.module('../../services/agent-watcher-manager.js', () => ({ createOrReschedule: vi.fn() }));
// What the server answers the runner's data requests (`data:factory_status` at a start).
const sendRemoteData = vi.fn(async (): Promise<unknown> => ({ factory: true }));
mock.module('../../services/remote-data-channel.js', () => ({
  sendRemoteData,
  configureRemoteDataTransport: vi.fn(),
}));
mock.module('../../services/thread-manager.js', () => ({
  getThread: vi.fn(),
  getThreadMessages: vi.fn(),
}));
mock.module('../../services/thread-service/create.js', () => ({ createAndStartThread: vi.fn() }));

import { z } from 'zod';

import {
  type AgentToolDefinition,
  grantAgentMcpHttp,
  revokeAgentMcpHttp,
  stopAgentMcpHttp,
  takeAgentMcpResult,
} from '../../services/agent-mcp-http.js';
import {
  withBrowserMcpServer,
  withWatchMcpServer,
} from '../../services/agent-startup/agent-profile.js';
import { expectDefined, expectHttpMcpEntry } from '../helpers/builders-agents.js';
import { unmockedExport } from '../helpers/unmocked-export.js';

afterAll(() => stopAgentMcpHttp());

/** A thread of a project that its owner drives: every tool of the server is listed. */
const OWN = { projectId: 'p1', source: 'web' };

async function instructionsOf(entry: { url: string; headers: Record<string, string> }) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(entry.url), {
      requestInit: { headers: entry.headers },
    }),
  );
  try {
    return client.getInstructions() ?? '';
  } finally {
    await client.close();
  }
}

async function listTools(entry: { url: string; headers: Record<string, string> }) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(entry.url), {
      requestInit: { headers: entry.headers },
    }),
  );
  try {
    return (await client.listTools()).tools.map((t) => t.name);
  } finally {
    await client.close();
  }
}

describe('funny MCP servers over HTTP', () => {
  test('an issue factory thread is not offered funny_watch', async () => {
    // A pending watcher keeps a factory step from ending: #490 waited an hour on one.
    const servers = expectDefined(
      await withWatchMcpServer('factory-thread', 'u1', undefined, { source: 'factory' }),
    );
    const tools = await listTools(expectHttpMcpEntry(servers.funny));
    expect(tools).not.toContain('funny_watch');
    expect(tools).toContain('funny_run_checks');

    const own = expectDefined(
      await withWatchMcpServer('own-thread', 'u1', undefined, { source: 'web' }),
    );
    expect(await listTools(expectHttpMcpEntry(own.funny))).toContain('funny_watch');
  });

  test('the funny server is an always-loaded HTTP entry with its tools', async () => {
    const servers = expectDefined(await withWatchMcpServer('t1', 'u1', undefined, OWN));
    // A copy: bun's toMatchObject writes the asymmetric matchers into the object
    // it checks, which would replace `url` before listTools reads it.
    expect({ ...servers.funny }).toMatchObject({
      type: 'http',
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/funny$/),
      alwaysLoad: true,
    });
    expect((await listTools(expectHttpMcpEntry(servers.funny))).sort()).toEqual([
      'funny_automation_create',
      'funny_automation_delete',
      'funny_automation_list',
      'funny_automation_trigger',
      'funny_automation_update',
      'funny_delete_secret',
      'funny_factory_control',
      'funny_factory_dismiss_finding',
      'funny_factory_request_approval',
      'funny_factory_run',
      'funny_factory_runs',
      'funny_factory_send_issues',
      'funny_factory_subscribe',
      'funny_factory_unsubscribe',
      'funny_issue_comment',
      'funny_issue_create',
      'funny_issue_list',
      'funny_issue_read',
      'funny_issue_update',
      'funny_list_secrets',
      'funny_move_to_worktree',
      'funny_read_thread',
      'funny_remove_queued_message',
      'funny_request_secret',
      'funny_run_checks',
      'funny_run_command',
      'funny_search_threads',
      'funny_send_to_thread',
      'funny_settings_get',
      'funny_spawn_thread',
      'funny_stop_command',
      'funny_thread_changes',
      'funny_thread_set_stage',
      'funny_watch',
    ]);
  });

  test.each([
    ['an unknown thread', undefined],
    ['a scratch thread', { isScratch: true, projectId: '', source: 'web' }],
    ['a sandbox thread', { ...OWN, runtime: 'sandbox' }],
    ['a read-only thread', { ...OWN, readOnly: 1 }],
    ['a factory thread', { ...OWN, source: 'factory' }],
  ])('%s is listed no factory, issue or automation tool', async (name, thread) => {
    const servers = expectDefined(
      await withWatchMcpServer(`hidden ${name}`, 'u1', undefined, thread),
    );
    const tools = await listTools(expectHttpMcpEntry(servers.funny));
    const ownerTools = tools.filter(
      (tool) =>
        /^funny_(factory|automation|issue)_/.test(tool) && tool !== 'funny_factory_report_finding',
    );
    expect(ownerTools).toEqual([]);
    expect(tools).not.toContain('funny_settings_get');
    expect(tools).not.toContain('funny_delete_secret');
    // Only the thread the factory started to implement a run reports findings.
    expect(tools.includes('funny_factory_report_finding')).toBe(name === 'a factory thread');
    expect(tools).toContain('funny_run_checks');
  });

  test('a project whose owner has no factory is listed no factory tool', async () => {
    sendRemoteData.mockResolvedValueOnce({ factory: false });
    const servers = expectDefined(await withWatchMcpServer('no-factory', 'u1', undefined, OWN));
    expect(sendRemoteData).toHaveBeenLastCalledWith('data:factory_status', {
      threadId: 'no-factory',
    });
    const tools = await listTools(expectHttpMcpEntry(servers.funny));
    expect(tools.filter((tool) => tool.startsWith('funny_factory_'))).toEqual([]);
    expect(tools).toContain('funny_automation_list');
    expect(await instructionsOf(expectHttpMcpEntry(servers.funny))).not.toContain('factory');

    // The factory is turned on: the next start lists the tools again.
    const next = expectDefined(await withWatchMcpServer('no-factory', 'u1', undefined, OWN));
    expect(await listTools(expectHttpMcpEntry(next.funny))).toContain('funny_factory_runs');
  });

  test('a thread the server would refuse is not asked about', async () => {
    sendRemoteData.mockClear();
    await withWatchMcpServer('scratch-no-ask', 'u1', undefined, {
      isScratch: true,
      projectId: '',
    });
    expect(sendRemoteData).not.toHaveBeenCalled();
  });

  test('a thread an automation started keeps the factory tools, not the automation ones', async () => {
    const servers = expectDefined(
      await withWatchMcpServer('automation-thread', 'u1', undefined, {
        ...OWN,
        source: 'automation',
      }),
    );
    const tools = await listTools(expectHttpMcpEntry(servers.funny));
    expect(tools).toContain('funny_factory_runs');
    expect(tools.filter((tool) => tool.startsWith('funny_automation_'))).toEqual([]);
    expect(tools).not.toContain('funny_delete_secret');
  });

  test('the instructions a thread gets name only the tools it is listed', async () => {
    const own = expectDefined(await withWatchMcpServer('instr-own', 'u1', undefined, OWN));
    expect(await instructionsOf(expectHttpMcpEntry(own.funny))).toContain('funny_factory_control');

    const scratch = expectDefined(
      await withWatchMcpServer('instr-scratch', 'u1', undefined, {
        isScratch: true,
        projectId: '',
      }),
    );
    const text = await instructionsOf(expectHttpMcpEntry(scratch.funny));
    expect(text).not.toMatch(/factory|automation/);
    expect(text).toContain('funny_run_checks');
  });

  test('one thread token opens both servers; unknown servers are not found', async () => {
    const watch = expectDefined(await withWatchMcpServer('t2', 'u1', undefined));
    const all = expectDefined(await withBrowserMcpServer('t2', 'u1', watch));
    expect(expectHttpMcpEntry(all.funny_browser).headers).toEqual(
      expectHttpMcpEntry(all.funny).headers,
    );
    expect(await listTools(expectHttpMcpEntry(all.funny_browser))).toContain('browser_open');

    const unknown = await fetch(expectHttpMcpEntry(all.funny).url.replace(/\/funny$/, '/nope'), {
      method: 'POST',
      headers: expectHttpMcpEntry(all.funny).headers,
    });
    expect(unknown.status).toBe(404);
  });

  test("another thread's token is a different one", async () => {
    const a = expectDefined(await withWatchMcpServer('t3', 'u1', undefined));
    const b = expectDefined(await withWatchMcpServer('t4', 'u1', undefined));
    expect(expectHttpMcpEntry(a.funny).headers.Authorization).not.toBe(
      expectHttpMcpEntry(b.funny).headers.Authorization,
    );
  });

  test('records completed tool results per thread in FIFO order and clears on revoke', async () => {
    const tools: AgentToolDefinition[] = [
      {
        name: 'echo_text',
        description: 'Echoes text',
        schema: { value: z.string() },
        run: async (args: { value: string }) => ({
          content: [{ type: 'text', text: `echo:${args.value}` }],
        }),
      },
      {
        name: 'fail_tool',
        description: 'Returns an error result',
        schema: {},
        run: async () => ({
          content: [{ type: 'text', text: 'boom' }],
          isError: true,
        }),
      },
    ];
    const entry = grantAgentMcpHttp(
      {
        name: 'record_test',
        instructions: () => '',
        tools: () => tools,
      },
      { threadId: 't-rec', userId: 'u1' },
    );

    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), {
        requestInit: { headers: entry.headers },
      }),
    );
    try {
      await client.callTool({ name: 'echo_text', arguments: { value: 'one' } });
      await client.callTool({ name: 'echo_text', arguments: { value: 'two' } });
      await client.callTool({ name: 'fail_tool', arguments: {} });
    } finally {
      await client.close();
    }

    expect(takeAgentMcpResult('t-rec', 'mcp__record_test__echo_text')).toBe('echo:one');
    expect(takeAgentMcpResult('t-rec', 'mcp__record_test__echo_text')).toBe('echo:two');
    expect(takeAgentMcpResult('t-rec', 'mcp__record_test__echo_text')).toBeNull();

    const errJson = takeAgentMcpResult('t-rec', 'mcp__record_test__fail_tool');
    expect(errJson).not.toBeNull();
    expect(JSON.parse(errJson!)).toEqual({
      content: [{ type: 'text', text: 'boom' }],
      isError: true,
    });

    // Revoking clears any unconsumed results for that thread.
    const client2 = new Client({ name: 'test', version: '1.0.0' });
    await client2.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), {
        requestInit: { headers: entry.headers },
      }),
    );
    try {
      await client2.callTool({ name: 'echo_text', arguments: { value: 'three' } });
    } finally {
      await client2.close();
    }
    revokeAgentMcpHttp('t-rec');
    expect(takeAgentMcpResult('t-rec', 'mcp__record_test__echo_text')).toBeNull();
  });
});
