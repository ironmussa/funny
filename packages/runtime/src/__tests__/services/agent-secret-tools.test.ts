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

import { err, ok } from 'neverthrow';

import {
  deleteSecretToolDefinition,
  listSecretsToolDefinition,
  secretToolDefinition,
} from '../../services/agent-secret-tools.js';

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

// Regression: an orchestrator asked the owner again for a DigitalOcean token it
// had as a file, and searched the system keyring for it: nothing told it what it had.
describe('funny_list_secrets', () => {
  const text = (r: { content: { text: string }[] }) => r.content[0].text;

  test("lists the project's secrets and the thread's live files by name, never a value", async () => {
    const projectSecrets = vi.fn(async () =>
      ok([
        { name: 'CLOUDFLARE_API_TOKEN', value: 'cf-value-1234', description: 'DNS and WAF' },
        { name: 'RAILWAY_API_TOKEN', value: 'rw-value-5678' },
      ]),
    );
    const secretFiles = vi.fn(async () => [
      { requestId: 'req-do', name: 'DIGITALOCEAN_TOKEN', expiresAt: '2026-12-18T03:42:57.000Z' },
    ]);
    const tool = listSecretsToolDefinition(ctx, { projectSecrets, secretFiles });

    const out = text((await tool.run({}, undefined)) as never);

    // The thread from the grant, never from the model.
    expect(projectSecrets).toHaveBeenCalledWith('t1');
    expect(secretFiles).toHaveBeenCalledWith('u1', 't1');
    expect(out).toContain('- CLOUDFLARE_API_TOKEN: DNS and WAF');
    expect(out).toContain('- RAILWAY_API_TOKEN');
    expect(out).toContain(
      '- DIGITALOCEAN_TOKEN: $FUNNY_SECRET_FILES_DIR/req-do until 2026-12-18T03:42:57.000Z',
    );
    expect(out).not.toContain('cf-value-1234');
    expect(out).not.toContain('rw-value-5678');
  });

  test('says when there is nothing, and when the project secrets could not be read', async () => {
    const none = listSecretsToolDefinition(ctx, {
      projectSecrets: async () => ok([]),
      secretFiles: async () => [],
    });
    expect(text((await none.run({}, undefined)) as never)).toBe(
      'Project secrets: none.\nSecret files of this thread: none.',
    );

    const failed = listSecretsToolDefinition(ctx, {
      projectSecrets: async () => err('data channel down'),
      secretFiles: async () => {
        throw new Error('disk');
      },
    });
    const out = text((await failed.run({}, undefined)) as never);
    expect(out).toContain('Project secrets: could not be read (data channel down).');
    expect(out).toContain('Secret files of this thread: none.');
  });
});

describe('funny_request_secret guidance', () => {
  test('steers reusable credentials to a project secret and points to funny_list_secrets', () => {
    const tool = secretToolDefinition(ctx, vi.fn() as never);
    expect(tool.description).toContain('funny_list_secrets');
    expect(tool.description).toContain('threads you start do not see it');
  });
});

describe('funny_delete_secret', () => {
  const run = async (
    answer: () => unknown,
    args: Record<string, unknown> = { name: 'API_KEY', reason: 'rotated' },
  ) => {
    const request = vi.fn(async () => answer());
    const out = await deleteSecretToolDefinition(ctx, request as never).run(args, undefined);
    return { request, isError: out.isError, text: (out.content[0] as { text: string }).text };
  };

  test('asks the owner for this thread, and says nothing is deleted yet', async () => {
    const asked = { id: 'req-7', name: 'API_KEY', scope: 'user', otherScopeRemains: false };
    const own = await run(() => asked, {
      name: 'API_KEY',
      reason: 'rotated',
      threadId: 'someone-elses-thread',
    });
    expect(own.request).toHaveBeenCalledWith('data:request_secret_deletion', {
      threadId: 't1',
      name: 'API_KEY',
      scope: 'user',
      reason: 'rotated',
    });
    expect(own.isError).toBeUndefined();
    // The line the card reads its request from.
    expect(own.text).toStartWith('secret_request: req-7\n');
    expect(own.text).toContain('Nothing is deleted yet');
  });

  test('says when a secret of the same name stays in the other scope', async () => {
    const { text } = await run(() => ({
      id: 'req-7',
      name: 'API_KEY',
      scope: 'project',
      otherScopeRemains: true,
    }));
    expect(text).toContain('the shared project secret API_KEY');
    expect(text).toContain('also a personal secret named API_KEY, which stays');
  });

  test('a refusal, an older server and a broken answer are errors, never a success', async () => {
    const refused = await run(() => ({ error: 'forbidden', message: 'needs admin access' }));
    expect(refused).toMatchObject({ isError: true, text: 'needs admin access' });

    const old = await run(() => {
      throw new Error('operation is not allowed');
    });
    expect(old.isError).toBe(true);
    expect(old.text).toContain('project settings');

    expect((await run(() => undefined)).isError).toBe(true);
  });
});
