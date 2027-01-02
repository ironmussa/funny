import type { PulseCounts, PulseEntityType, PulseIndexItem } from '@funny/shared/contracts/pulse';
import {
  Activity,
  CheckCheck,
  ExternalLink,
  Factory,
  Inbox,
  MessagesSquare,
  Pause,
  Play,
  RotateCw,
  Workflow,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { type MessageStreamHandle } from '@/components/thread/MessageStream';
import { ThreadConversation } from '@/components/thread/ThreadConversation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { usePulseState } from '@/data/pulse/hooks';
import { pulseMayHaveChanged } from '@/data/pulse/queries';
import { pulseApi } from '@/lib/api/pulse';
import { buildPath } from '@/lib/url';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

type FilterKind = 'all' | PulseEntityType;

const EMPTY_COUNTS: PulseCounts = {
  total: 0,
  unread: 0,
  threads: 0,
  factory: 0,
  automations: 0,
  workflows: 0,
};

const STATUS_VARIANT = {
  waiting: 'warning',
  blocked: 'warning',
  failed: 'error',
  completed_unread: 'success',
  resolved: 'muted',
} as const;

function PulseRadarBar({
  counts,
  paused,
  filter,
  showIndexDrawer,
  onToggleFilter,
  onMarkAllSeen,
  onTogglePaused,
}: {
  counts: PulseCounts;
  paused: boolean;
  filter: FilterKind;
  showIndexDrawer: boolean;
  onToggleFilter: (kind: FilterKind) => void;
  onMarkAllSeen: () => void;
  onTogglePaused: () => void;
}) {
  const { t } = useTranslation();
  const variantFor = (kind: FilterKind) =>
    showIndexDrawer && filter === kind ? 'secondary' : 'ghost';

  return (
    <div className="border-border bg-background/80 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
      <div className="flex items-center gap-2">
        <Activity className="text-primary h-4 w-4" />
        <span className="text-sm font-medium">{t('pulse.title', 'Pulse')}</span>
        <div className="ml-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant={variantFor('all')}
            onClick={() => onToggleFilter('all')}
            data-testid="pulse-filter-all"
          >
            {t('pulse.pending', 'Pending ({{count}})', { count: counts.total })}
          </Button>
          <Button
            size="xs"
            variant={variantFor('thread')}
            onClick={() => onToggleFilter('thread')}
            data-testid="pulse-filter-threads"
          >
            <MessagesSquare className="h-3.5 w-3.5" />
            {t('pulse.threads', 'Threads ({{count}})', { count: counts.threads })}
          </Button>
          <Button
            size="xs"
            variant={variantFor('factory_run')}
            onClick={() => onToggleFilter('factory_run')}
            data-testid="pulse-filter-factory"
          >
            <Factory className="h-3.5 w-3.5" />
            {t('pulse.factory', 'Factory ({{count}})', { count: counts.factory })}
          </Button>
          <Button
            size="xs"
            variant={variantFor('automation_run')}
            onClick={() => onToggleFilter('automation_run')}
            data-testid="pulse-filter-automations"
          >
            <Inbox className="h-3.5 w-3.5" />
            {t('pulse.automations', 'Automations ({{count}})', { count: counts.automations })}
          </Button>
          {counts.workflows > 0 && (
            <Button
              size="xs"
              variant={variantFor('workflow_approval')}
              onClick={() => onToggleFilter('workflow_approval')}
              data-testid="pulse-filter-workflows"
            >
              <Workflow className="h-3.5 w-3.5" />
              {t('pulse.workflows', 'Workflows ({{count}})', { count: counts.workflows })}
            </Button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {counts.unread > 0 && (
          <Button
            size="xs"
            variant="muted"
            onClick={onMarkAllSeen}
            data-testid="pulse-mark-all-seen"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            {t('pulse.markSeen', 'Mark seen')}
          </Button>
        )}
        <Button
          size="xs"
          variant={paused ? 'secondary' : 'ghost'}
          onClick={onTogglePaused}
          data-testid="pulse-pause-toggle"
        >
          {paused ? (
            <>
              <Play className="h-3.5 w-3.5" />
              {t('pulse.paused', 'Paused')}
            </>
          ) : (
            <>
              <Pause className="h-3.5 w-3.5" />
              {t('pulse.live', 'Live')}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

function PulseIndexDrawer({
  items,
  onOpenItem,
}: {
  items: PulseIndexItem[];
  onOpenItem: (item: PulseIndexItem) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="border-border bg-muted/30 max-h-56 shrink-0 overflow-y-auto border-b px-4 py-2"
      data-testid="pulse-index-drawer"
    >
      {items.length === 0 ? (
        <p className="text-muted-foreground py-2 text-xs">
          {t('pulse.emptyCategory', 'Nothing pending in this category.')}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li
              key={item.id}
              className="border-border/60 bg-background flex items-center justify-between gap-3 rounded-md border px-3 py-1.5 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <Badge variant={STATUS_VARIANT[item.status] ?? 'muted'}>
                    {item.status.replace('_', ' ')}
                  </Badge>
                  {item.projectName && (
                    <span className="text-muted-foreground text-2xs truncate">
                      {item.projectName}
                    </span>
                  )}
                  <span className="text-foreground truncate font-medium">{item.title}</span>
                </div>
                <p className="text-muted-foreground mt-0.5 truncate">{item.summary}</p>
              </div>
              <Button
                size="xs"
                variant="ghost"
                className="shrink-0"
                onClick={() => onOpenItem(item)}
              >
                {t('pulse.open', 'Open')}
                <ExternalLink className="h-3 w-3" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PulseBody({
  loading,
  error,
  threadId,
  streamRef,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  threadId: string | null;
  streamRef: React.RefObject<MessageStreamHandle | null>;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <div className="text-muted-foreground flex flex-1 items-center justify-center gap-2 text-sm">
        <Spinner />
        {t('pulse.starting', 'Starting Pulse…')}
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="space-y-1">
          <p className="text-destructive text-sm font-medium">{error}</p>
          <p className="text-muted-foreground text-xs">
            {t('pulse.connectRunnerHint', 'Connect an online runner to start your Pulse thread.')}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={onRetry} data-testid="pulse-retry">
          <RotateCw className="h-3.5 w-3.5" />
          {t('pulse.retry', 'Retry')}
        </Button>
      </div>
    );
  }
  if (!threadId) return null;
  return (
    <ThreadProvider threadId={threadId}>
      <ThreadConversation
        streamRef={streamRef}
        onOpenLightbox={() => {}}
        className="min-h-0 flex-1"
      />
    </ThreadProvider>
  );
}

/**
 * `/pulse` — Per-user proactive briefing and coordination surface.
 */
export function PulseView() {
  const navigate = useNavigate();
  const streamRef = useRef<MessageStreamHandle>(null);
  const ensuredRef = useRef(false);
  const selectThread = useThreadStore((s) => s.selectThread);
  const state = usePulseState();

  const [ensuredThreadId, setEnsuredThreadId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [showIndexDrawer, setShowIndexDrawer] = useState(false);

  const stateLoaded = state !== undefined;
  const serverThreadId = state?.threadId ?? null;
  const threadId = serverThreadId ?? ensuredThreadId;
  const loading = !error && !threadId;

  useEffect(() => {
    if (!stateLoaded || serverThreadId || ensuredRef.current) return;
    ensuredRef.current = true;
    let cancelled = false;
    void pulseApi.ensureThread().then((res) => {
      if (cancelled) return;
      if (res.isErr()) {
        setError(res.error.message);
        return;
      }
      setEnsuredThreadId(res.value.threadId);
      pulseMayHaveChanged();
    });
    return () => {
      cancelled = true;
    };
  }, [stateLoaded, serverThreadId, retryCount]);

  useEffect(() => {
    if (!threadId) return;
    void selectThread(threadId);
  }, [threadId, selectThread]);

  const handleRetry = useCallback(() => {
    ensuredRef.current = false;
    setError(null);
    setRetryCount((n) => n + 1);
  }, []);

  const handleTogglePaused = useCallback(async () => {
    if (!state) return;
    const res = await pulseApi.setPaused(!state.paused);
    if (res.isOk()) pulseMayHaveChanged();
  }, [state]);

  const handleMarkAllSeen = useCallback(async () => {
    const res = await pulseApi.markSeen({ all: true });
    if (res.isOk()) pulseMayHaveChanged();
  }, []);

  const handleOpenItem = useCallback(
    async (item: PulseIndexItem) => {
      if (!item.seenAt) {
        const res = await pulseApi.markSeen({ itemIds: [item.id] });
        if (res.isOk()) pulseMayHaveChanged();
      }
      navigate(buildPath(item.deepLink));
    },
    [navigate],
  );

  const handleToggleFilter = useCallback(
    (next: FilterKind) => {
      if (showIndexDrawer && filter === next) {
        setShowIndexDrawer(false);
      } else {
        setFilter(next);
        setShowIndexDrawer(true);
      }
    },
    [filter, showIndexDrawer],
  );

  const filteredItems = (state?.items ?? []).filter(
    (item) => filter === 'all' || item.entityType === filter,
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" data-testid="pulse-view">
      <PulseRadarBar
        counts={state?.counts ?? EMPTY_COUNTS}
        paused={Boolean(state?.paused)}
        filter={filter}
        showIndexDrawer={showIndexDrawer}
        onToggleFilter={handleToggleFilter}
        onMarkAllSeen={() => void handleMarkAllSeen()}
        onTogglePaused={() => void handleTogglePaused()}
      />
      {showIndexDrawer && (
        <PulseIndexDrawer items={filteredItems} onOpenItem={(item) => void handleOpenItem(item)} />
      )}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <PulseBody
          loading={loading}
          error={error}
          threadId={threadId}
          streamRef={streamRef}
          onRetry={handleRetry}
        />
      </div>
    </div>
  );
}
