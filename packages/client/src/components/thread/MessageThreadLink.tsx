import type { Thread } from '@funny/shared';
/**
 * A link to a funny thread written in a message (issue #595), shown as a chip
 * with the thread's title and status. A plain click opens the thread inside the
 * app (client-side navigation); a thread that cannot be read keeps the link as
 * it was written (`fallback`).
 */
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { useContext, useLayoutEffect, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { openThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { ThreadChip, type ChipVariant } from '@/components/ui/chip';
import { useLinkedThread } from '@/data/threads/hooks';
import { LeftViewScope, useLeftViewPath } from '@/hooks/use-left-view';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { getStatusLabels } from '@/lib/thread-utils';
import { buildThreadDetailPath, buildThreadPath } from '@/navigation/thread-paths';

/** A click the browser should handle itself (new tab / window, download). */
function isModifiedClick(event: MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * Where the chip opens the thread: in the grid, or beside the board view the
 * message is shown in (as `SpawnedThreadLink` does).
 */
function useThreadLinkPath(threadId: string, thread: Thread | undefined): string {
  const leftView = useContext(LeftViewScope);
  const besideLeftView = useLeftViewPath();
  if (leftView && thread) return besideLeftView(buildThreadDetailPath(thread));
  return buildThreadPath({ id: threadId });
}

export function MessageThreadLink({
  threadId,
  fallback = null,
  variant,
}: {
  threadId: string;
  /** What is shown when the thread cannot be read: the link as written. */
  fallback?: ReactNode;
  variant?: ChipVariant;
}) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const linked = useLinkedThread(threadId);
  const thread = linked.status === 'found' ? linked.thread : undefined;
  const path = useThreadLinkPath(threadId, thread);
  if (linked.status === 'missing') return <>{fallback}</>;

  const label = threadDisplayTitle(thread?.title, threadId);
  const tooltip = thread
    ? `${label} · ${getStatusLabels(t)[thread.status] ?? thread.status}`
    : t('thread.linkLoading', 'Thread {{id}}', { id: threadId });
  return (
    <ThreadChip
      label={label}
      href={path}
      onClick={(event) => {
        if (isModifiedClick(event)) return;
        event.preventDefault();
        // Ask the grid itself when it is shown: a URL that already names the
        // thread changes nothing, and its column may be scrolled out of view.
        if (openThreadInGrid(threadId)) return;
        navigate(path);
      }}
      title={tooltip}
      variant={variant}
      data-testid={`message-thread-link-${threadId}`}
    />
  );
}

/**
 * The chip for a thread link of rendered Markdown, beside the link's own
 * anchor: the anchor is hidden while the chip shows, and shown again (with its
 * original URL and behaviour) when the thread cannot be read.
 */
export function MarkdownThreadLink({
  threadId,
  showAnchor,
}: {
  threadId: string;
  /** Show or hide the link's own anchor (owned by the rendered Markdown). */
  showAnchor: (shown: boolean) => void;
}) {
  const missing = useLinkedThread(threadId).status === 'missing';
  useLayoutEffect(() => {
    showAnchor(missing);
  }, [showAnchor, missing]);
  return missing ? null : <MessageThreadLink threadId={threadId} />;
}
