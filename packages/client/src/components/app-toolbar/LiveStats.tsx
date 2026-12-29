import type { ActionRun, MergeQueueEntry, Thread } from '@funny/shared';
import { Clock, ListOrdered, MessagesSquare, PlayCircle, type LucideIcon } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ToolbarTip } from '@/components/app-toolbar/ToolbarTip';
import { CheckIcon } from '@/components/PRSummaryCard';
import { ActivityLine } from '@/components/thread/ActivityLine';
import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { ThreadPowerline } from '@/components/ThreadPowerline';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useActiveRunsIn } from '@/data/github-actions/hooks';
import { useMergeQueuesIn } from '@/data/merge-queue/hooks';
import { useGitHubRepoProjectIds, useProjects } from '@/data/projects/hooks';
import { useLoadedThreadsIn } from '@/data/threads/hooks';
import { useLeftViewPath } from '@/hooks/use-left-view';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { etaLabel, rollupIcon } from '@/lib/merge-queue';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';

/**
 * What is going on now, beside the user's avatar: the threads that wait for the
 * user (only while there are any), the threads at work, the pull requests in
 * GitHub's merge queue and the Actions runs that have not ended. Each figure
 * opens the list behind it. They follow the project filter: the picked
 * projects, or every project.
 */
export function LiveStats() {
  const { t } = useTranslation();
  const { projectIds } = useProjectScope();
  return (
    <div
      role="group"
      aria-label={t('liveStats.label')}
      className="flex items-center"
      data-testid="live-stats"
    >
      <ThreadStats projectIds={projectIds} />
      <GitHubStats projectIds={projectIds} />
    </div>
  );
}

const AT_WORK = new Set<Thread['status']>(['running', 'pending', 'setting_up']);

function ThreadStats({ projectIds }: { projectIds: readonly string[] }) {
  const { t } = useTranslation();
  const threads = useLoadedThreadsIn(projectIds).filter((thread) => !thread.archived);
  const waiting = threads.filter((thread) => thread.status === 'waiting');
  const running = threads.filter((thread) => AT_WORK.has(thread.status));
  return (
    <>
      {/* First, so that it comes and goes without moving the others. */}
      {waiting.length > 0 && (
        <Stat
          id="waiting"
          icon={Clock}
          count={waiting.length}
          label={t('liveStats.waiting', { count: waiting.length })}
          tone="text-thread-icon-waiting"
        >
          {(close) => <ThreadRows threads={waiting} onOpened={close} />}
        </Stat>
      )}
      <Stat
        id="threads"
        icon={MessagesSquare}
        count={running.length}
        label={t('liveStats.running', { count: running.length })}
      >
        {(close) => <ThreadRows threads={running} onOpened={close} />}
      </Stat>
    </>
  );
}

/** Nothing for projects without a GitHub repository; no queue where none is used. */
function GitHubStats({ projectIds }: { projectIds: readonly string[] }) {
  const { t } = useTranslation();
  const projects = useProjects();
  const scope = useMemo(
    () => (projectIds.length > 0 ? projectIds : projects.map((project) => project.id)),
    [projectIds, projects],
  );
  const repoProjectIds = useGitHubRepoProjectIds(scope);
  const queue = useMergeQueuesIn(repoProjectIds);
  const runs = useActiveRunsIn(repoProjectIds);
  if (repoProjectIds.length === 0) return null;
  return (
    <>
      {queue.enabled && (
        <Stat
          id="merge-queue"
          icon={ListOrdered}
          count={queue.entries.length}
          label={t('liveStats.queue', { count: queue.entries.length })}
        >
          {() => queue.entries.map((entry) => <QueueRow key={entry.pr.url} entry={entry} />)}
        </Stat>
      )}
      <Stat
        id="actions"
        icon={PlayCircle}
        count={runs.length}
        label={t('liveStats.actions', { count: runs.length })}
      >
        {() => runs.map((run) => <RunRow key={run.id} run={run} />)}
      </Stat>
    </>
  );
}

/** One figure: an icon and its count, muted at zero, that opens its list. */
function Stat({
  id,
  icon: Icon,
  count,
  label,
  tone = 'text-foreground',
  children,
}: {
  id: string;
  icon: LucideIcon;
  count: number;
  /** The figure in words: the button's name and the list's title. */
  label: string;
  /** The color while there is something. */
  tone?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ToolbarTip label={label}>
        <PopoverTrigger asChild>
          <Button variant="muted" size="xs" aria-label={label} data-testid={`live-stats-${id}`}>
            <span className={cn('flex items-center gap-1 tabular-nums', count > 0 && tone)}>
              <Icon className="icon-base" />
              {count}
            </span>
          </Button>
        </PopoverTrigger>
      </ToolbarTip>
      <PopoverContent
        align="end"
        padding="sm"
        className="w-96"
        data-testid={`live-stats-${id}-popover`}
      >
        <div className="px-2 py-1 text-sm font-medium">{label}</div>
        {count > 0 && (
          <ScrollArea className={cn('max-h-80', count > 10 && 'h-80')}>
            <div className="flex flex-col">{children(() => setOpen(false))}</div>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  );
}

const ROW_CLASS =
  'hover:bg-accent block w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-xs';

/** Each thread as the other lists show it: its title over its powerline (project / branch). */
function ThreadRows({ threads, onOpened }: { threads: Thread[]; onOpened: () => void }) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const besideLeftView = useLeftViewPath();
  const projects = useProjects();
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  return threads.map((thread) => {
    const project = projectsById.get(thread.projectId);
    const open = () => {
      navigate(besideLeftView(buildPath(getThreadRoute(thread))));
      onOpened();
    };
    return (
      // Not a `<button>`: the title may hold a PR chip, itself a button and a link.
      <div
        key={thread.id}
        role="button"
        tabIndex={0}
        className={ROW_CLASS}
        data-testid={`live-stats-thread-${thread.id}`}
        onClick={open}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          open();
        }}
      >
        <div className="flex min-w-0 flex-col items-start gap-0.5">
          <ThreadTitle thread={thread} />
          {project ? (
            <ThreadPowerline
              thread={thread}
              projectName={project.name}
              projectColor={project.color}
              className="max-w-full"
            />
          ) : (
            <span className="text-muted-foreground">{t('liveStats.noProject')}</span>
          )}
        </div>
      </div>
    );
  });
}

function QueueRow({ entry }: { entry: MergeQueueEntry }) {
  return (
    <a
      href={entry.pr.url}
      target="_blank"
      rel="noopener noreferrer"
      className={ROW_CLASS}
      data-testid={`live-stats-pr-${entry.pr.number}`}
    >
      <ActivityLine
        icon={<CheckIcon check={rollupIcon(entry.checksState)} />}
        state={etaLabel(entry.estimatedSecondsToMerge)}
      >
        #{entry.pr.number} {entry.pr.title}
      </ActivityLine>
    </a>
  );
}

function RunRow({ run }: { run: ActionRun }) {
  const { t } = useTranslation();
  return (
    <a
      href={run.html_url}
      target="_blank"
      rel="noopener noreferrer"
      className={ROW_CLASS}
      data-testid={`live-stats-run-${run.id}`}
    >
      <ActivityLine
        icon={<CheckIcon check={run} />}
        state={t(run.status === 'in_progress' ? 'liveStats.runRunning' : 'liveStats.runQueued')}
      >
        {run.name}
        {run.display_title ? ` · ${run.display_title}` : null}
      </ActivityLine>
    </a>
  );
}
