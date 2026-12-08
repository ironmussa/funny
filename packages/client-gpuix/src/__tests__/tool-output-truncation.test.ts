import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createAuthSessionStore,
  createThreadNavigationStore,
  createThreadWorkspaceStore,
} from '@funny/client-core';
import type { ToolCall } from '@funny/shared';
import { truncateToolOutput } from '@funny/shared/tool-output';

import { createNativeGitStatusStore } from '../git-status-state';
import { createNativeClientComposition } from '../platform/composition';
import type { NativeHeaders } from '../platform/transport';
import { NativeAuthService } from '../services/auth';
import { NativeThreadDataService } from '../services/thread-data';
import { toolOutputDisplayText, truncatedToolOutputNotice } from '../tool-output-truncation';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

class HeadersStub implements NativeHeaders {
  get(): string | null {
    return null;
  }
  forEach(): void {}
}

const call = (fields: Partial<ToolCall> = {}): ToolCall => ({
  id: 'tc1',
  messageId: 'm1',
  name: 'Bash',
  input: '{"command":"cat big"}',
  ...fields,
});

const bigOutput = 'H'.repeat(16_000) + 'x'.repeat(30_720) + 'T'.repeat(4_000);

describe('truncated tool output display', () => {
  test('shows the head, the omitted size and the tail', () => {
    const toolCall = call(truncateToolOutput(bigOutput));
    const text = toolOutputDisplayText(toolCall);
    expect(text).toBe(`${'H'.repeat(16_000)}\n\n… 30 KB omitted …\n\n${'T'.repeat(4_000)}`);
    expect(truncatedToolOutputNotice(toolCall)).toBe('Output truncated: 30 KB not shown.');
  });

  test('a loaded whole output replaces the truncated one', () => {
    const toolCall = call(truncateToolOutput(bigOutput));
    expect(toolOutputDisplayText(toolCall, bigOutput)).toBe(bigOutput);
  });

  test('an output that is not truncated is shown as it is, and the input while running', () => {
    expect(toolOutputDisplayText(call({ output: 'done' }))).toBe('done');
    expect(truncatedToolOutputNotice(call({ output: 'done' }))).toBeNull();
    expect(toolOutputDisplayText(call())).toBe('{"command":"cat big"}');
  });
});

describe('loading a whole tool output', () => {
  function setup(status = 200) {
    const directory = mkdtempSync(join(tmpdir(), 'funny-tool-output-'));
    directories.push(directory);
    const requests: string[] = [];
    const composition = createNativeClientComposition({
      dataDirectory: directory,
      persistentSession: false,
      diagnosticSink: () => undefined,
      fetch: async (url) => {
        const parsed = new URL(url);
        requests.push(parsed.pathname + parsed.search);
        const body =
          status === 200
            ? { result: { data: { toolCallId: 'tc1', output: bigOutput } } }
            : { error: { message: 'Not found', data: { httpStatus: status } } };
        return {
          status,
          ok: status < 300,
          headers: new HeadersStub(),
          text: async () => JSON.stringify(body),
        };
      },
    });
    const authState = createAuthSessionStore();
    const auth = new NativeAuthService({
      platform: composition.platform,
      cookies: composition.cookies,
      state: authState,
      clientOrigin: composition.clientOrigin,
    });
    const data = new NativeThreadDataService({
      composition,
      auth,
      authState,
      navigation: createThreadNavigationStore(),
      workspace: createThreadWorkspaceStore(),
      gitStatus: createNativeGitStatusStore(),
    });
    return { data, requests };
  }

  test('reads threads.toolCallOutput for the thread and the call', async () => {
    const { data, requests } = setup();
    expect(await data.loadToolCallOutput('t1', 'tc1')).toBe(bigOutput);
    const input = encodeURIComponent(JSON.stringify({ id: 't1', toolCallId: 'tc1' }));
    expect(requests).toEqual([`/api/trpc/threads.toolCallOutput?input=${input}`]);
  });

  test('a failed read rejects', async () => {
    const { data } = setup(404);
    await expect(data.loadToolCallOutput('t1', 'tc1')).rejects.toBeDefined();
  });
});
