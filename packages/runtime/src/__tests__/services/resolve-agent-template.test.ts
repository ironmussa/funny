import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const remoteGetAgentTemplate = vi.fn();
const remoteUpdateThread = vi.fn(async () => undefined);
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/remote-thread-data-client.js', () => ({
  remoteGetAgentTemplate,
  remoteUpdateThread,
}));

import { resolveAgentTemplate } from '../../services/agent-startup/resolve-agent-template.js';

const live = { id: 'tpl-1', name: 'Shared', systemPrompt: 'changed since' };
const resolve = (agentTemplateCopy: string | null) =>
  resolveAgentTemplate({
    threadId: 't1',
    provider: 'deepagent',
    thread: { id: 't1', agentTemplateId: 'tpl-1', agentTemplateCopy } as never,
  });

describe('the template a thread runs with', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    remoteGetAgentTemplate.mockResolvedValue(live);
  });

  test("is the thread's own copy, not what its owner made of it later", async () => {
    const out = await resolve(JSON.stringify({ ...live, systemPrompt: 'as shown' }));
    expect(out.systemPrompt).toBe('as shown');
    expect(remoteGetAgentTemplate).not.toHaveBeenCalled();
  });

  test('a thread from before the copy takes the current one and keeps it', async () => {
    expect((await resolve(null)).systemPrompt).toBe('changed since');
    expect(remoteUpdateThread).toHaveBeenCalledWith('t1', {
      agentTemplateCopy: JSON.stringify(live),
    });
  });
});
