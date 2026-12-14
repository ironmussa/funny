import type { RealtimeEffect } from '@funny/client-core';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { readThreadRow } from '@/data/threads/read';
import { showAgentNotification } from '@/hooks/use-notifications';
import { gridThreadPath } from '@/lib/grid-url';
import { isFactoryThread } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { useThreadStore } from '@/stores/thread-store';
import { getNavigate } from '@/stores/thread-store-internals';
import { readActiveThreadView } from '@/stores/thread-view';

// Desktop notification for a finished or failed agent run.

/** What a notification needs to know about a thread. */
interface NotifiedThread {
  title?: string;
  branch?: string;
  source?: string;
}

function findThread(threadId: string): NotifiedThread {
  const active = readActiveThreadView(useThreadStore.getState());
  if (active?.id === threadId) {
    return {
      title: active.title,
      branch: active.branch,
      source: active.source,
    };
  }
  const t = readThreadRow(threadId);
  if (t) {
    return {
      title: t.title,
      branch: t.branch,
      source: t.source,
    };
  }
  return {};
}

function buildNotificationTitle(info: { title?: string; branch?: string }): string {
  const parts = ['funny'];
  if (info.branch) parts.push(info.branch);
  if (info.title) parts.push(info.title);
  return parts.join(' — ');
}

export function maybeNotifyAgentResult(
  threadId: string,
  data: Extract<RealtimeEffect, { type: 'agent-result' }>,
): void {
  const status = data.status;
  const info = findThread(threadId);
  // The issue factory's step threads end all the time; the factory board says
  // how its runs go, so their ends show no notification and play no sound.
  if (isFactoryThread(info)) return;
  const title = buildNotificationTitle(info);
  // A click always opens the thread in the grid view, never the single thread view.
  const url = buildPath(gridThreadPath(threadId));
  const onClick = () => {
    const navigate = getNavigate();
    if (navigate) showThreadInGrid(threadId, navigate);
  };
  if (status === 'completed') {
    showAgentNotification(title, 'Agent finished', {
      tag: `agent-result-${threadId}`,
      skipIfViewingThreadId: threadId,
      url,
      onClick,
    });
  } else if (status === 'failed' || status === 'error') {
    const reason = data.errorReason ? ` — ${data.errorReason}` : '';
    showAgentNotification(title, `Agent failed${reason}`, {
      tag: `agent-result-${threadId}`,
      skipIfViewingThreadId: threadId,
      url,
      onClick,
    });
  }
}
