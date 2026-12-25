/**
 * The factory view's analytics layout, laid out like the analytics view
 * (`AnalyticsView`): the factory's health right now, over every listed run
 * (the filters do not change it), the server-computed outcome breakdown, then
 * how integration went over the runs the filters keep.
 */
import { BarChart3 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { FACTORY_METRICS_WINDOW_DAYS, summarizeFactoryRuns } from '@/data/factory/metrics';
import type { FactoryQueueRun } from '@/lib/api/factory';

import { FactoryHealthStats } from './FactoryHealthHeader';
import { FactoryIntegrationStats } from './FactoryIntegrationStats';
import { FactoryOutcomeBreakdown } from './FactoryOutcomeBreakdown';
import { FactoryOutcomeSeries } from './FactoryOutcomeSeries';

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3" data-testid={`factory-analytics-${id}`}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function OutcomeBreakdownSection({
  projectIds,
  singleProjectId,
  projectNameById,
}: {
  projectIds: string[];
  singleProjectId?: string | null;
  projectNameById?: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  const [pickedProjectId, setPickedProjectId] = useState<string | undefined>(undefined);
  const projectId =
    singleProjectId ??
    (pickedProjectId && projectIds.includes(pickedProjectId) ? pickedProjectId : projectIds[0]);

  if (!projectId) return null;

  return (
    <Section id="outcomes" title={t('factoryView.analytics.outcomes', 'Outcome breakdown')}>
      {!singleProjectId && projectIds.length > 1 ? (
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-xs">
            {t('factoryView.outcomes.project', 'Project')}
          </span>
          <Select value={projectId} onValueChange={setPickedProjectId}>
            <SelectTrigger size="xs" className="w-56" data-testid="factory-outcomes-project-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {projectIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {projectNameById?.get(id) ?? id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <FactoryOutcomeBreakdown projectId={projectId} />
      <h3
        className="text-foreground pt-2 text-xs font-medium"
        data-testid="factory-outcome-series-title"
      >
        {t('factoryView.analytics.overTime', 'Over time')}
      </h3>
      <FactoryOutcomeSeries projectId={projectId} />
    </Section>
  );
}

export function FactoryAnalytics({
  runs,
  filtered,
  now,
  singleProjectId,
  projectNameById,
}: {
  /** Every listed run: what the health figures cover. */
  runs: FactoryQueueRun[] | undefined;
  /** The runs the filters keep: what the integration figures cover. */
  filtered: FactoryQueueRun[] | undefined;
  now: number;
  /** Set when the factory view is filtered to one project. */
  singleProjectId?: string | null;
  /** Project names by id, used when selecting which project's breakdown to show. */
  projectNameById?: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  if (!runs) return <LoadingState testId="factory-analytics-loading" />;
  const integrated = summarizeFactoryRuns(filtered ?? [], { now }).runs > 0;
  const projectIds = [...new Set(runs.map((run) => run.projectId))];
  if (runs.length === 0 && !singleProjectId) {
    return (
      <EmptyState
        icon={BarChart3}
        title={t('factoryView.analytics.empty', 'No factory runs to measure')}
        testId="factory-analytics-empty"
      />
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-6 px-6 py-6" data-testid="factory-analytics">
        {runs.length > 0 ? (
          <Section id="health" title={t('factoryView.analytics.health', 'Right now')}>
            <FactoryHealthStats runs={runs} now={now} />
          </Section>
        ) : null}
        <OutcomeBreakdownSection
          projectIds={projectIds}
          singleProjectId={singleProjectId}
          projectNameById={projectNameById}
        />
        {runs.length > 0 ? (
          <Section
            id="integration"
            title={t('factory.metrics.title', 'Integration, last {{days}} days', {
              days: FACTORY_METRICS_WINDOW_DAYS,
            })}
          >
            {integrated ? (
              <FactoryIntegrationStats runs={filtered ?? []} now={now} />
            ) : (
              <EmptyState
                fill={false}
                padding="md"
                title={t(
                  'factoryView.analytics.noIntegration',
                  'No run the filters keep started in this period',
                )}
                testId="factory-analytics-no-integration"
              />
            )}
          </Section>
        ) : null}
      </div>
    </ScrollArea>
  );
}
