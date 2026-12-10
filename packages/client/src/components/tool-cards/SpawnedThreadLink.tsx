import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { Button } from '@/components/ui/button';
import { useLeftViewPath } from '@/hooks/use-left-view';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { useThreadById } from '@/lib/thread-selectors';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { useOptionalThreadId, useOptionalThreadProjectId } from '@/stores/thread-context';

/**
 * The route of a thread the open thread spawned. Its row when it is loaded;
 * otherwise a spawn in the same project shares the parent's project (or is
 * scratch, like a scratch parent). A spawn into another project with no
 * loaded row has no known route: null.
 */
function useSpawnedThreadRoute(threadId: string, otherProject: boolean): string | null {
  const row = useThreadById(threadId);
  const parentId = useOptionalThreadId();
  const parentProjectId = useOptionalThreadProjectId();
  if (row) return getThreadRoute(row);
  if (otherProject || !parentId) return null;
  return getThreadRoute({
    id: threadId,
    projectId: parentProjectId ?? '',
    isScratch: !parentProjectId,
  });
}

/** "Open thread" on a `funny_spawn_thread` card, shown while the card is collapsed too. */
export function SpawnedThreadLink({
  threadId,
  otherProject,
}: {
  threadId: string;
  otherProject: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const besideLeftView = useLeftViewPath();
  const route = useSpawnedThreadRoute(threadId, otherProject);
  return (
    <Button
      variant="outline"
      size="xs"
      className="pointer-events-auto shrink-0"
      onClick={(event) => {
        // The card header toggles the card; the link only opens the thread.
        event.stopPropagation();
        if (route) navigate(besideLeftView(buildPath(route)));
        else showThreadInGrid(threadId, navigate);
      }}
      data-testid={`mcp-tool-card-open-spawned-thread-${threadId}`}
    >
      <ExternalLink className="icon-xs" />
      {t('tools.mcp.openSpawnedThread', 'Open thread')}
    </Button>
  );
}
