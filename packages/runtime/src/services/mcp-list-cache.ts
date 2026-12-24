import type { AgentProvider, McpServer } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { okAsync, ResultAsync, type Result } from 'neverthrow';

const MCP_LIST_CACHE_TTL_MS = 3 * 60_000;
const mcpListCache = new Map<string, { servers: McpServer[]; expiresAt: number }>();
const mcpListInflight = new Map<string, Promise<Result<McpServer[], DomainError>>>();

export function cachedMcpList(
  key: string,
  loader: () => ResultAsync<McpServer[], DomainError>,
): ResultAsync<McpServer[], DomainError> {
  const cached = mcpListCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return okAsync(cached.servers);
  }

  let inflight = mcpListInflight.get(key);
  if (!inflight) {
    let promise!: Promise<Result<McpServer[], DomainError>>;
    promise = Promise.resolve(loader()).then((result) => {
      if (result.isOk() && mcpListInflight.get(key) === promise) {
        mcpListCache.set(key, {
          servers: result.value,
          expiresAt: Date.now() + MCP_LIST_CACHE_TTL_MS,
        });
      }
      return result;
    });
    mcpListInflight.set(key, promise);
    const clear = () => {
      if (mcpListInflight.get(key) === promise) mcpListInflight.delete(key);
    };
    void promise.then(clear, clear);
    inflight = promise;
  }

  return new ResultAsync(inflight);
}

/** The last list kept for a key, `fresh` while {@link cachedMcpList} would still answer with it. */
export function lastMcpList(key: string): { servers: McpServer[]; fresh: boolean } | undefined {
  const cached = mcpListCache.get(key);
  return cached && { servers: cached.servers, fresh: cached.expiresAt > Date.now() };
}

export function mcpListCacheKey(
  projectPath: string,
  provider: AgentProvider,
  claudeConfigDir?: string,
): string {
  return `${provider}::${projectPath}::${claudeConfigDir ?? ''}`;
}

export function invalidateMcpListCache(projectPath?: string): void {
  if (!projectPath) {
    mcpListCache.clear();
    mcpListInflight.clear();
    return;
  }
  const needle = `::${projectPath}::`;
  for (const key of mcpListCache.keys()) {
    if (key.includes(needle)) mcpListCache.delete(key);
  }
  for (const key of mcpListInflight.keys()) {
    if (key.includes(needle)) mcpListInflight.delete(key);
  }
}
