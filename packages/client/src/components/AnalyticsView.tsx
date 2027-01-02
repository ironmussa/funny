import type { AnalyticsOverview, AnalyticsTimeline } from '@funny/shared/contracts/analytics';
import {
  BarChart3,
  Plus,
  Eye,
  LayoutList,
  ClipboardList,
  DollarSign,
  Archive,
  Check,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ProjectFilterPopover } from '@/components/all-threads/ProjectFilterPopover';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useProjects } from '@/data/projects/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { api } from '@/lib/api';

import { MetricCard } from './analytics/MetricCard';
import { TimeRangeSelector, type TimeRange } from './analytics/TimeRangeSelector';

// Lazy-loaded: recharts is ~85KB, only pulled in when the user opens this view
const StageDistributionChart = lazy(() =>
  import('./analytics/StageDistributionChart').then((m) => ({ default: m.StageDistributionChart })),
);
const ModelCharts = lazy(() =>
  import('./analytics/ModelCharts').then((m) => ({ default: m.ModelCharts })),
);
const TimelineChart = lazy(() =>
  import('./analytics/TimelineChart').then((m) => ({ default: m.TimelineChart })),
);

const ChartFallback = () => <LoadingState label="Loading…" />;

type OverviewData = AnalyticsOverview;
type TimelineData = AnalyticsTimeline;

export function AnalyticsView() {
  const { t } = useTranslation();
  const projects = useProjects();
  // The project shown is the project scope (`/analytics?projects=<id>`). The numbers are
  // for one project or for all: with several picked, they are for all.
  const scope = useProjectScope();
  const projectId = scope.projectId ?? '__all__';
  const [projectFilterOpen, setProjectFilterOpen] = useState(false);
  const [timeRange, setTimeRange] = useState<TimeRange>('month');
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [timeline, setTimeline] = useState<TimelineData | null>(null);
  // The filters of the last request that settled. Loading is derived from it, so
  // a filter change shows the spinner in the same render.
  const [settledKey, setSettledKey] = useState<string | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === projectId),
    [projects, projectId],
  );

  // Auto-derive groupBy from timeRange so we don't need a separate selector
  const groupBy =
    // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
    timeRange === 'day'
      ? 'day'
      : timeRange === 'week'
        ? 'day'
        : timeRange === 'month'
          ? 'week'
          : 'month';

  const requestKey = `${projectId}|${timeRange}|${groupBy}`;
  const loading = settledKey !== requestKey;

  useEffect(() => {
    // A request superseded by a newer filter must not settle the newer key's
    // spinner or overwrite its data when it finishes last.
    let cancelled = false;
    Promise.all([
      api.analyticsOverview(projectId === '__all__' ? undefined : projectId, timeRange),
      api.analyticsTimeline(projectId === '__all__' ? undefined : projectId, timeRange, groupBy),
    ])
      .then(([overviewRes, timelineRes]) => {
        if (cancelled) return;
        setOverview(overviewRes.isOk() ? overviewRes.value : null);
        setTimeline(timelineRes.isOk() ? timelineRes.value : null);
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled) setSettledKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, timeRange, groupBy, requestKey]);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {/* Header */}
      <div className="border-border flex items-center gap-3 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <BarChart3 className="icon-sm text-muted-foreground" /> {t('analytics.title')}
          </h2>
        </div>
      </div>

      {/* Filters */}
      <div className="border-border/50 flex items-center gap-2 border-b px-4 py-2">
        <ProjectFilterPopover
          open={projectFilterOpen}
          onOpenChange={setProjectFilterOpen}
          projects={projects}
          projectFilter={scope.projectId}
          filteredProjectName={selectedProject?.name}
          onChange={scope.setProjectId}
          testId="analytics-project-filter"
        />

        <div className="bg-border h-4 w-px" />

        <TimeRangeSelector value={timeRange} onChange={setTimeRange} />
      </div>

      {/* Content */}
      {loading ? (
        <LoadingState testId="analytics-loading" label="Loading…" />
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto max-w-4xl space-y-6 px-6 py-6">
            {!overview ? (
              <EmptyState
                fill={false}
                padding="lg"
                className="my-4"
                testId="analytics-no-data"
                title={t('analytics.noData')}
              />
            ) : (
              <>
                {/* Metric Cards */}
                <div
                  className="grid grid-cols-2 gap-3 lg:grid-cols-3"
                  data-testid="analytics-metric-cards"
                >
                  <MetricCard
                    title={t('analytics.tasksCreated')}
                    value={overview.createdCount}
                    icon={<Plus className="icon-sm" />}
                    color="blue"
                  />
                  <MetricCard
                    title={t('analytics.tasksCompleted')}
                    value={overview.completedCount}
                    icon={<Check className="icon-sm" />}
                    color="green"
                  />
                  <MetricCard
                    title={t('analytics.movedToPlanning')}
                    value={overview.movedToPlanningCount}
                    icon={<ClipboardList className="icon-sm" />}
                    color="violet"
                  />
                  <MetricCard
                    title={t('analytics.movedToReview')}
                    value={overview.movedToReviewCount}
                    icon={<Eye className="icon-sm" />}
                    color="amber"
                  />
                  <MetricCard
                    title={t('analytics.movedToDone')}
                    value={overview.movedToDoneCount}
                    icon={<LayoutList className="icon-sm" />}
                    color="violet"
                  />
                  <MetricCard
                    title={t('analytics.movedToArchived')}
                    value={overview.movedToArchivedCount}
                    icon={<Archive className="icon-sm" />}
                    color="red"
                  />
                </div>

                {/* Cost card */}
                {overview.totalCost > 0 && (
                  <div
                    className="border-border flex items-center justify-between rounded-lg border p-4"
                    data-testid="analytics-cost-card"
                  >
                    <div>
                      <p className="text-muted-foreground text-xs">{t('analytics.totalCost')}</p>
                      <p className="mt-1 text-xl font-bold">${overview.totalCost.toFixed(4)}</p>
                    </div>
                    <div className="bg-status-success/10 text-status-success/80 rounded-md p-2">
                      <DollarSign className="icon-base" />
                    </div>
                  </div>
                )}

                {!!overview.dailyByModel?.length && (
                  <Suspense fallback={<ChartFallback />}>
                    <ModelCharts overview={overview} allTime={timeRange === 'all'} />
                  </Suspense>
                )}

                {/* Stage Distribution */}
                <div
                  className="border-border rounded-lg border p-5"
                  data-testid="analytics-stage-chart"
                >
                  <h3 className="mb-4 text-sm font-semibold">
                    {t('analytics.currentDistribution')}
                  </h3>
                  <Suspense fallback={<ChartFallback />}>
                    <StageDistributionChart data={overview.currentStageDistribution} />
                  </Suspense>
                </div>

                {/* Timeline */}
                {timeline && (
                  <div
                    className="border-border rounded-lg border p-5"
                    data-testid="analytics-timeline-chart"
                  >
                    <h3 className="mb-4 text-sm font-semibold">{t('analytics.timeline')}</h3>
                    <Suspense fallback={<ChartFallback />}>
                      <TimelineChart
                        created={timeline.createdByDate}
                        completed={timeline.completedByDate}
                        movedToPlanning={timeline.movedToPlanningByDate ?? []}
                        movedToReview={timeline.movedToReviewByDate}
                        movedToDone={timeline.movedToDoneByDate}
                        movedToArchived={timeline.movedToArchivedByDate ?? []}
                        groupBy={groupBy}
                      />
                    </Suspense>
                  </div>
                )}
              </>
            )}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
