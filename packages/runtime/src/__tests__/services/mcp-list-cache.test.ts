import { beforeEach, describe, expect, test, vi } from 'bun:test';

import type { McpServer } from '@funny/shared';
import { internal } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import {
  cachedMcpList,
  invalidateMcpListCache,
  mcpListCacheKey,
} from '../../services/mcp-list-cache.js';

const SERVERS: McpServer[] = [{ name: 'test', type: 'stdio', command: 'echo', status: 'ok' }];

describe('mcp-list-cache', () => {
  beforeEach(() => {
    invalidateMcpListCache();
  });

  test('caches successful MCP server listings and deduplicates concurrent loads', async () => {
    let resolveLoad!: (servers: McpServer[]) => void;
    const loader = vi.fn(() =>
      ResultAsync.fromSafePromise(
        new Promise<McpServer[]>((r) => {
          resolveLoad = r;
        }),
      ),
    );
    const key = mcpListCacheKey('/repo', 'claude');

    const p1 = cachedMcpList(key, loader);
    const p2 = cachedMcpList(key, loader);
    resolveLoad(SERVERS);

    expect((await p1)._unsafeUnwrap()).toEqual(SERVERS);
    expect((await p2)._unsafeUnwrap()).toEqual(SERVERS);
    expect((await cachedMcpList(key, loader))._unsafeUnwrap()).toEqual(SERVERS);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  test('does not cache errors and invalidates by projectPath', async () => {
    const loader = vi
      .fn()
      .mockReturnValueOnce(errAsync(internal('cli failed')))
      .mockReturnValue(okAsync(SERVERS));
    const key = mcpListCacheKey('/repo', 'claude');

    expect((await cachedMcpList(key, loader)).isErr()).toBe(true);
    expect((await cachedMcpList(key, loader))._unsafeUnwrap()).toEqual(SERVERS);
    expect(loader).toHaveBeenCalledTimes(2);

    invalidateMcpListCache('/repo');
    expect((await cachedMcpList(key, loader))._unsafeUnwrap()).toEqual(SERVERS);
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
