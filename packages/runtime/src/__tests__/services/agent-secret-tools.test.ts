/**
 * `funny_request_secret` (openspec agent-secret-requests): the thread comes
 * from the grant, never the model; the answer names the request and never
 * carries a value; a refusal is an error the agent reads.
 */
import { describe, expect, mock, test, vi } from 'bun:test';

// The tool gets its request function from each test; the real data channel
// (and the modules it loads) stays out of the import graph.
mock.module('../../services/remote-data-channel.js', () => ({ sendRemoteData: vi.fn() }));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { secretToolDefinition } from '../../services/agent-secret-tools.js';

const ctx = { threadId: 't1', userId: 'u1' };

describe('funny_request_secret', () => {
  test('asks the server for this thread and returns the request id', async () => {
    const request = vi.fn(async () => ({
      type: 'data:secret_request_create_response',
      id: 'req-1',
      name: 'STRIPE_KEY',
      delivery: 'secret',
      expiresAt: '2026-12-03T10:30:00.000Z',
    }));
    const tool = secretToolDefinition(ctx, request as never);
    const result = await tool.run(
      {
        name: 'STRIPE_KEY',
        reason: 'billing tests',
        delivery: 'secret',
        threadId: 'someone-elses-thread',
      },
      undefined,
    );

    expect(request).toHaveBeenCalledWith('data:secret_request_create', {
      threadId: 't1',
      name: 'STRIPE_KEY',
      reason: 'billing tests',
      delivery: 'secret',
    });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]).toMatchObject({ type: 'text' });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('secret_request: req-1');
    expect(text).toContain('Do not ask for it in the chat');
    expect(text).toContain('If you need it to continue, end your turn now');
  });

  test('a refusal is an error the agent reads', async () => {
    const request = vi.fn(async () => ({
      type: 'data:secret_request_create_response',
      error: 'invalid',
      message: 'This name is reserved.',
    }));
    const result = await secretToolDefinition(ctx, request as never).run(
      {
        name: 'GH_TOKEN',
        reason: 'push',
        delivery: 'secret',
      },
      undefined,
    );
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toBe('This name is reserved.');
  });
});

describe('funny_request_secret — a file the user already gave', () => {
  const ask = (existing: 'saved' | 'delivered') =>
    secretToolDefinition(
      ctx,
      vi.fn(async () => ({
        type: 'data:secret_request_create_response',
        id: 'req-9',
        name: 'DIGITALOCEAN_TOKEN',
        delivery: 'file',
        expiresAt: '2026-12-17T10:00:00.000Z',
        existing,
      })) as never,
    ).run({ name: 'DIGITALOCEAN_TOKEN', reason: 'droplet', delivery: 'file' }, undefined);

  test('a file on disk is named, with no card and no waiting', async () => {
    const result = await ask('delivered');
    expect(result.isError).toBeUndefined();
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('secret_request: req-9');
    expect(text).toContain('no card was shown');
    expect(text).toContain('already in the file "$FUNNY_SECRET_FILES_DIR/req-9"');
    expect(text).toContain('until 2026-12-17T10:00:00.000Z');
    expect(text).not.toContain('end your turn now');
  });

  test('an answer not yet written says when the file appears', async () => {
    const text = ((await ask('saved')).content[0] as { text: string }).text;
    expect(text).toContain('written when your next turn starts');
    expect(text).toContain('no card was shown');
  });
});

describe('an older server', () => {
  test('refusing the operation hides the tool from later starts', async () => {
    const { resetSecretRequestsSupport, secretRequestsSupported } =
      await import('../../services/agent-startup/secret-requests-support.js');
    resetSecretRequestsSupport();
    expect(secretRequestsSupported()).toBe(true);

    const request = vi.fn(async () => {
      throw new Error('operation is not allowed');
    });
    const result = await secretToolDefinition(ctx, request as never).run(
      { name: 'API_KEY', reason: 'tests', delivery: 'secret' },
      undefined,
    );
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('does not take secret requests');
    expect(secretRequestsSupported()).toBe(false);
    resetSecretRequestsSupport();
  });
});
