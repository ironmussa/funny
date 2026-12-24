import type { McpServer } from '@funny/shared';
import { Plug, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipCode } from '@/components/ui/tooltip-code';
import { api } from '@/lib/api';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';

import { isVisibleMcpServer } from './available-mcp-servers-utils';

interface AvailableMcpServersProps {
  projectPath?: string;
  projectId?: string;
  provider?: string;
  className?: string;
}

function mcpSettingsPath(projectId?: string): string {
  return projectId
    ? buildPath(`/projects/${projectId}/settings/mcp-server`)
    : buildPath('/settings/mcp-server');
}

const MCP_TRANSPORT_FALLBACK: Record<McpServer['type'], string> = {
  stdio: 'Local command',
  http: 'Remote HTTP',
  sse: 'Streaming SSE',
};

const MCP_SOURCE_FALLBACK: Record<NonNullable<McpServer['source']>, string> = {
  project: 'Project',
  user: 'User',
};

function getMcpEndpoint(server: McpServer): string | null {
  if (server.url) return server.url;
  if (server.command) return [server.command, ...(server.args ?? [])].join(' ');
  return null;
}

/** True when a browser API (e.g. `requestIdleCallback`) exists as a function in this engine. */
function isCallable(value: unknown): value is (...args: never[]) => void {
  return typeof value === 'function';
}

/** Runs `run` when the browser is idle (or after `fallbackMs`), and returns its cancel. */
function scheduleIdle(run: () => void, timeout: number, fallbackMs: number): () => void {
  const id = isCallable(globalThis.requestIdleCallback)
    ? requestIdleCallback(run, { timeout })
    : window.setTimeout(run, fallbackMs);
  return () => {
    if (isCallable(globalThis.cancelIdleCallback)) cancelIdleCallback(id);
    else window.clearTimeout(id);
  };
}

export function AvailableMcpServers({
  projectPath,
  projectId,
  provider = 'claude',
  className,
}: AvailableMcpServersProps) {
  const { t } = useTranslation();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(false);
  const prevLoadKeyRef = useRef<string | undefined>(undefined);
  const requestSeqRef = useRef(0);

  const load = useCallback(
    async (requestSeq: number) => {
      if (!projectPath) {
        if (requestSeq === requestSeqRef.current) setServers([]);
        return;
      }
      const known = await api.listKnownMcpServers(projectPath, provider, projectId);
      if (requestSeq !== requestSeqRef.current) return;
      if (known.isOk() && known.value.servers.length > 0) {
        setServers(known.value.servers);
        setLoading(false);
      }
      if (known.isOk() && !known.value.provisional) {
        setServers(known.value.servers);
        setLoading(false);
        return;
      }
      const result = await api.listMcpServers(projectPath, provider, projectId);
      if (requestSeq !== requestSeqRef.current) return;
      setServers(result.isOk() ? result.value.servers : []);
      setLoading(false);
    },
    [projectPath, projectId, provider],
  );

  useEffect(() => {
    const loadKey = projectPath ? `${projectPath}:${provider}:${projectId ?? ''}` : undefined;
    if (loadKey === prevLoadKeyRef.current) return;
    prevLoadKeyRef.current = loadKey;
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;
    setLoading(Boolean(projectPath));
    // Listing MCP servers makes the runner shell out to the provider CLI (~seconds)
    // and is purely informational chrome below the composer — not needed for the
    // thread to be usable. Defer to idle so it doesn't hold a socket while the
    // on-screen thread is still loading its messages.
    const cancelIdle = scheduleIdle(() => void load(requestSeq), 4000, 500);
    return () => {
      cancelIdle();
      if (prevLoadKeyRef.current === loadKey) {
        prevLoadKeyRef.current = undefined;
      }
    };
  }, [projectPath, provider, projectId, load]);

  if (!projectPath) return null;

  const visibleServers = servers.filter(isVisibleMcpServer);

  return (
    <div
      className={cn(
        'mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground',
        className,
      )}
      data-testid="available-mcp-servers"
    >
      <Link
        to={mcpSettingsPath(projectId)}
        className="hover:bg-muted hover:text-foreground inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 transition-colors"
        data-testid="available-mcp-settings-link"
        aria-label={t('newThread.configureMcp')}
      >
        <Plug className="size-3.5" />
        <span>{t('newThread.availableMcp')}</span>
      </Link>
      {loading ? (
        <Spinner size="xs" data-testid="available-mcp-loading" />
      ) : visibleServers.length === 0 ? (
        <span className="text-muted-foreground/60" data-testid="available-mcp-empty">
          {t('newThread.noMcpServers')}
        </span>
      ) : (
        visibleServers.map((server) => {
          const needsAuth = server.status === 'needs_auth';
          const endpoint = getMcpEndpoint(server);
          const transportLabel = t(
            `mcp.transport.${server.type}`,
            MCP_TRANSPORT_FALLBACK[server.type],
          );
          const sourceLabel = server.source
            ? t(`mcp.source.${server.source}`, MCP_SOURCE_FALLBACK[server.source])
            : t('mcp.source.unknown', 'Unknown');
          const statusLabel = needsAuth ? t('mcp.needsAuth') : t('mcp.status.ready', 'Ready');

          return (
            <Tooltip key={server.name}>
              <TooltipTrigger asChild>
                <Badge
                  variant={needsAuth ? 'warning' : 'outline'}
                  size="xs"
                  data-testid={`available-mcp-${server.name}`}
                  aria-label={needsAuth ? `${server.name}: ${t('mcp.needsAuth')}` : server.name}
                >
                  {needsAuth && <ShieldAlert aria-hidden="true" />}
                  {server.name}
                </Badge>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="start"
                variant="padded"
                className="w-72 text-left"
              >
                <div className="flex items-start justify-between gap-3">
                  <p className="text-foreground min-w-0 truncate font-medium">{server.name}</p>
                  <span className="border-border bg-muted text-muted-foreground text-2xs shrink-0 rounded-full border px-1.5 py-0.5 font-mono leading-none uppercase">
                    {server.type}
                  </span>
                </div>
                <dl className="mt-2 space-y-1.5">
                  <div className="grid grid-cols-[74px_minmax(0,1fr)] gap-2">
                    <dt className="text-muted-foreground">
                      {t('mcp.tooltip.transport', 'Transport')}
                    </dt>
                    <dd className="text-foreground truncate">{transportLabel}</dd>
                  </div>
                  <div className="grid grid-cols-[74px_minmax(0,1fr)] gap-2">
                    <dt className="text-muted-foreground">{t('mcp.tooltip.scope', 'Scope')}</dt>
                    <dd className="text-foreground truncate">{sourceLabel}</dd>
                  </div>
                  {endpoint && (
                    <div className="grid grid-cols-[74px_minmax(0,1fr)] gap-2">
                      <dt className="text-muted-foreground">
                        {server.url
                          ? t('mcp.tooltip.endpoint', 'Endpoint')
                          : t('mcp.tooltip.command', 'Command')}
                      </dt>
                      <dd className="text-foreground text-compact min-w-0 font-mono wrap-anywhere">
                        {server.url ? endpoint : <TooltipCode code={endpoint} language="bash" />}
                      </dd>
                    </div>
                  )}
                  <div className="grid grid-cols-[74px_minmax(0,1fr)] gap-2">
                    <dt className="text-muted-foreground">{t('mcp.tooltip.status', 'Status')}</dt>
                    <dd
                      className={cn('text-foreground truncate', needsAuth && 'text-status-warning')}
                    >
                      {statusLabel}
                    </dd>
                  </div>
                </dl>
                {needsAuth && (
                  <div className="border-status-warning/30 bg-status-warning/10 mt-2 rounded border px-2 py-1.5">
                    <p className="text-status-warning">{t('mcp.authHint')}</p>
                  </div>
                )}
              </TooltipContent>
            </Tooltip>
          );
        })
      )}
    </div>
  );
}
