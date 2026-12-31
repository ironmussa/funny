import type { InboxItem } from '@funny/shared';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { useAutomationInbox } from '@/data/automations/hooks';
import { watchInboxIssues } from '@/data/automations/inbox-issues';
import { loadInbox } from '@/data/automations/loaders';
import { parseRoute } from '@/hooks/route-parser';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useLeftView, useLeftViewPath } from '@/hooks/use-left-view';
import { useProjectScope } from '@/hooks/use-project-scope';
import { inboxRunPath } from '@/lib/left-view';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { goToThread } from '@/navigation/go-to-thread';
import { useInboxSortStore } from '@/stores/inbox-sort-store';

import { AutomationsDialog } from './automation-inbox/AutomationsDialog';
import { projectIdOf, sortInbox } from './automation-inbox/inbox-filter-logic';
import { InboxHeader, InboxSelectionLine } from './automation-inbox/InboxHeader';
import { InboxRunList } from './automation-inbox/InboxRunList';
import { useInboxFilters } from './automation-inbox/use-inbox-filters';
import { useInboxSelection } from './automation-inbox/use-inbox-selection';
import { useOpenLatestRun } from './automation-inbox/use-open-latest-run';

export function AutomationInboxView() {
  // A thread opened from the inbox keeps the inbox beside it (`?left=inbox`).
  const besideInbox = useLeftViewPath();
  const activeThreadId = useFocusedThreadId();
  const { runId: activeRunId } = useLeftView();
  const navigate = useNavigate();

  const { inbox } = useAutomationInbox();
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const sort = useInboxSortStore((s) => s.sort);

  // The project scope, picked in the app toolbar, narrows the inbox: `/inbox` shows every
  // project, `/inbox?projects=<id>,<id>` those. `…/inbox/automations` opens
  // the popup of the automations over it; the header's button opens it with no
  // navigation, so the run beside the inbox stays.
  const location = useLocation();
  const linked = parseRoute(location.pathname).inboxAutomations;
  const scope = useProjectScope();
  const { projectIds } = scope;
  const inScope = useMemo(
    () =>
      projectIds.length > 0 ? inbox.filter((i) => projectIds.includes(projectIdOf(i))) : inbox,
    [inbox, projectIds],
  );
  const pending = useMemo(() => inScope.filter((i) => i.run.triageStatus === 'pending'), [inScope]);
  // The runs still to review, or what the search finds among all of them.
  const filters = useInboxFilters(inScope);
  const { filtered } = filters;
  const listed = useMemo(() => sortInbox(filtered, sort), [filtered, sort]);
  const selection = useInboxSelection(listed);
  // Replaces `/inbox` in the history: back would only open the run again.
  // `pending`, not `listed`: the most recent run, whatever the order and the search.
  useOpenLatestRun(pending, !linked, (thread) =>
    goToThread(navigate, thread, { mapPath: besideInbox, replace: true }),
  );

  // Every run, reviewed and dismissed too: the search looks through them.
  useEffect(() => {
    void loadInbox();
    return watchInboxIssues();
  }, []);

  const closeAutomations = () => {
    setAutomationsOpen(false);
    if (linked) navigate(buildPath(scopedViewPath('/inbox', scope.projectIds)), { replace: true });
  };

  // Only navigate: the route sync closes the inbox in the same render
  // as the URL change. Closing it first showed the new-thread input
  // for a frame, since the URL (still /inbox) had no thread yet.
  // A run that started no agent has no thread: its own page opens in that place.
  const openRun = ({ run, thread }: InboxItem) => {
    if (thread) goToThread(navigate, thread, { mapPath: besideInbox });
    else navigate(buildPath(scopedViewPath(inboxRunPath(run.id), projectIds)));
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      <InboxHeader filters={filters} onManage={() => setAutomationsOpen(true)} />
      <InboxSelectionLine selection={selection} />

      <div className="flex min-h-0 flex-1 flex-col px-2 pb-1">
        <InboxRunList
          items={listed}
          search={filters.needle}
          hasFilters={filters.narrowed || scope.projectIds.length > 0}
          selection={selection}
          activeThreadId={activeThreadId}
          activeRunId={activeRunId}
          onOpen={openRun}
        />
      </div>

      <AutomationsDialog
        open={automationsOpen || linked}
        projectId={scope.projectId ?? null}
        onClose={closeAutomations}
      />
    </div>
  );
}
