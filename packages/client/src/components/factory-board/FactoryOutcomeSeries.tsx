/**
 * The factory's figures per week or month, one row per period, oldest last
 * (openspec factory-outcomes-over-time, D3/D9): the same run-level figures as
 * the breakdown, with their counts beside every share. A period without runs
 * says so; a period whose figures can still change carries an "open" badge.
 */
import type { FactoryOutcomePeriod } from '@funny/shared/contracts/factory-outcome-periods';
import type {
  FactoryOutcomePeriodRow,
  FactoryOutcomeSeriesResponse,
} from '@funny/shared/contracts/factory-outcomes';
import { LineChart } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useFactoryOutcomeSeries } from '@/data/factory/hooks';

import {
  DASH,
  formatDurability,
  formatDurationOrDash,
  formatShare,
  formatUsd,
  formatVersion,
} from './outcome-format';
import { periodLabel } from './OutcomeSelectionPicker';

/** How many periods the table shows. */
const SERIES_COUNT: Record<FactoryOutcomePeriod, number> = { week: 12, month: 12 };

function scorerNamesOf(data: FactoryOutcomeSeriesResponse | undefined): string[] {
  const names = (data?.periods ?? []).flatMap((row) =>
    (row.figures?.scores ?? []).map((score) => score.scorerName),
  );
  return [...new Set(names)].sort();
}

function PeriodRow({
  row,
  period,
  scorerNames,
}: {
  row: FactoryOutcomePeriodRow;
  period: FactoryOutcomePeriod;
  scorerNames: readonly string[];
}) {
  const { t } = useTranslation();
  const figures = row.figures;
  const scoreByName = new Map((figures?.scores ?? []).map((score) => [score.scorerName, score]));
  return (
    <tr
      className="hover:bg-muted/30"
      data-testid={`factory-outcome-series-row-${row.start.slice(0, 10)}`}
    >
      <td className="text-foreground px-3 py-2 font-medium whitespace-nowrap">
        {periodLabel(period, row.start)}
        {row.open && (
          <Badge
            variant="outline"
            className="ml-1.5"
            data-testid={`factory-outcome-series-open-${row.start.slice(0, 10)}`}
          >
            {t('factoryView.outcomes.series.open', 'open')}
          </Badge>
        )}
      </td>
      {figures ? (
        <>
          <td className="px-3 py-2 text-right tabular-nums">{figures.runs}</td>
          <td className="px-3 py-2 text-right tabular-nums">
            {formatShare(figures.mergedRuns, figures.runs)}
          </td>
          <td className="px-3 py-2 text-right tabular-nums">
            {formatShare(figures.firstReviewPassed, figures.firstReviewTotal)}
          </td>
          <td className="px-3 py-2 text-right tabular-nums">
            {figures.meanAgentFixes === null ? DASH : figures.meanAgentFixes.toFixed(1)}
          </td>
          <td className="px-3 py-2 text-right tabular-nums">{figures.ciRedRounds}</td>
          <td className="px-3 py-2 text-right tabular-nums">
            {formatDurationOrDash(figures.medianTimeToMergeMs)}
          </td>
          <td className="px-3 py-2 text-right tabular-nums">
            {formatUsd(figures.costPerMergedRunUsd)}
          </td>
          <td className="px-3 py-2 text-right tabular-nums">
            {figures.mergedWithoutPerson === null
              ? DASH
              : `${figures.mergedWithoutPerson}/${figures.mergedRuns}`}
          </td>
          <td className="px-3 py-2 text-right tabular-nums">
            {formatDurability(figures.durability)}
          </td>
          {scorerNames.map((name) => {
            const score = scoreByName.get(name);
            return (
              <td key={name} className="px-3 py-2 text-right tabular-nums">
                {score ? formatShare(score.passed, score.scored) : DASH}
              </td>
            );
          })}
          <td className="text-muted-foreground px-3 py-2">
            <span className="font-mono">{row.flowVersions.map(formatVersion).join(', ')}</span>
            {row.models.length > 0 && <span> · {row.models.join(', ')}</span>}
          </td>
        </>
      ) : (
        <td
          colSpan={10 + scorerNames.length}
          className="text-muted-foreground px-3 py-2 italic"
          data-testid={`factory-outcome-series-empty-${row.start.slice(0, 10)}`}
        >
          {t('factoryView.outcomes.series.noRuns', 'No runs started in it')}
        </td>
      )}
    </tr>
  );
}

export function FactoryOutcomeSeriesTable({
  data,
  period,
  onPeriodChange,
  isLoading = false,
  isError = false,
}: {
  data: FactoryOutcomeSeriesResponse | undefined;
  period: FactoryOutcomePeriod;
  onPeriodChange: (period: FactoryOutcomePeriod) => void;
  isLoading?: boolean;
  isError?: boolean;
}) {
  const { t } = useTranslation();
  const scorerNames = scorerNamesOf(data);
  const rows = [...(data?.periods ?? [])].reverse();
  const hasRuns = rows.some((row) => !row.empty);
  const heads = [
    t('factoryView.outcomes.col.runs', 'Runs'),
    t('factoryView.outcomes.col.merged', 'Merged'),
    t('factoryView.outcomes.col.firstReview', 'First review passed'),
    t('factoryView.outcomes.col.fixes', 'Mean fixes'),
    t('factoryView.outcomes.col.ciRed', 'Red CI'),
    t('factoryView.outcomes.col.toMerge', 'Median to merge'),
    t('factoryView.outcomes.col.costPerMerged', 'Per merged run'),
    t('factoryView.outcomes.col.mergedUnattended', 'Merged, nobody acted'),
    t('factoryView.outcomes.col.durability', 'Merges that held (14 d)'),
    ...scorerNames,
  ];

  return (
    <div className="space-y-3" data-testid="factory-outcome-series">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {t(
            'factoryView.outcomes.series.subtitle',
            'Runs by the {{period}} they started in (UTC). An open period can still change.',
            { period },
          )}
        </p>
        <ToggleGroup
          size="sm"
          variant="outline"
          value={[period]}
          onValueChange={([value]) => {
            if (value === 'week' || value === 'month') onPeriodChange(value);
          }}
          aria-label={t('factoryView.outcomes.series.periodLabel', 'Period')}
          data-testid="factory-outcome-series-period"
        >
          <ToggleGroupItem value="week" data-testid="factory-outcome-series-week">
            {t('factoryView.outcomes.series.weeks', 'Weeks')}
          </ToggleGroupItem>
          <ToggleGroupItem value="month" data-testid="factory-outcome-series-month">
            {t('factoryView.outcomes.series.months', 'Months')}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {isLoading ? (
        <LoadingState testId="factory-outcome-series-loading" />
      ) : isError ? (
        <EmptyState
          fill={false}
          padding="md"
          title={t('factoryView.outcomes.series.error', 'Could not load the figures over time')}
          testId="factory-outcome-series-error"
        />
      ) : !hasRuns ? (
        <EmptyState
          fill={false}
          padding="md"
          icon={LineChart}
          title={t('factoryView.outcomes.series.empty', 'No factory runs in these periods')}
          testId="factory-outcome-series-none"
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs" data-testid="factory-outcome-series-table">
              <thead className="border-border bg-muted/40 text-muted-foreground border-b">
                <tr>
                  <th className="px-3 py-2 font-medium">
                    {t('factoryView.outcomes.series.period', 'Period')}
                  </th>
                  {heads.map((head) => (
                    <th key={head} className="px-3 py-2 text-right font-medium">
                      {head}
                    </th>
                  ))}
                  <th className="px-3 py-2 font-medium">
                    {t('factoryView.outcomes.series.ran', 'Flow versions · models')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {rows.map((row) => (
                  <PeriodRow key={row.start} row={row} period={period} scorerNames={scorerNames} />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

export function FactoryOutcomeSeries({ projectId }: { projectId: string }) {
  const [period, setPeriod] = useState<FactoryOutcomePeriod>('week');
  const { data, isLoading, isError } = useFactoryOutcomeSeries(
    projectId,
    period,
    SERIES_COUNT[period],
  );
  return (
    <FactoryOutcomeSeriesTable
      data={data}
      period={period}
      onPeriodChange={setPeriod}
      isLoading={isLoading}
      isError={isError}
    />
  );
}
