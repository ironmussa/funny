import type { ThreadStage } from '@funny/shared';
import { useCallback, useMemo, useState } from 'react';

import { useStagesWithMore } from '@/data/threads/hooks';
import { loadMoreStageThreads } from '@/data/threads/loaders';

/** What the board's columns need to load more of their stage from the server. */
export interface KanbanColumnPages {
  withMore: ReadonlySet<ThreadStage>;
  loading: ReadonlySet<ThreadStage>;
  loadMore: (stage: ThreadStage) => void;
}

const NO_STAGES: ReadonlySet<ThreadStage> = new Set();

const withStage = (stages: ReadonlySet<ThreadStage>, stage: ThreadStage) =>
  new Set([...stages, stage]);

/**
 * Pages each kanban column on its own, over the projects the board shows. A
 * column whose request failed stops asking until the board's projects change
 * or it is opened again, so an unreachable server is not asked in a loop.
 */
export function useKanbanColumnPages(
  projectIds: readonly string[],
  /** A search is on: its few matches would leave every column's end in view and load everything. */
  paused: boolean,
): KanbanColumnPages {
  const more = useStagesWithMore(projectIds);
  const [loading, setLoading] = useState(NO_STAGES);
  const [failed, setFailed] = useState(NO_STAGES);
  const [shownIds, setShownIds] = useState(projectIds);
  if (shownIds !== projectIds) {
    setShownIds(projectIds);
    setFailed(NO_STAGES);
  }

  const loadMore = useCallback(
    (stage: ThreadStage) => {
      setLoading((prev) => withStage(prev, stage));
      void loadMoreStageThreads(projectIds, stage).then((loaded) => {
        if (!loaded) setFailed((prev) => withStage(prev, stage));
        setLoading((prev) => new Set([...prev].filter((other) => other !== stage)));
      });
    },
    [projectIds],
  );

  const withMore = useMemo(
    () => (paused ? NO_STAGES : new Set([...more].filter((stage) => !failed.has(stage)))),
    [more, failed, paused],
  );
  return { withMore, loading, loadMore };
}
