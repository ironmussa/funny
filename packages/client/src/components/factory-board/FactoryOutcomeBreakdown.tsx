/**
 * Outcome breakdown table for one project's factory (openspec
 * factory-definition-and-measurement, D1): figures grouped by step, provider,
 * model and flow version over a selectable 7, 30 or 90-day window.
 */
import {
  FACTORY_OUTCOMES_WINDOWS,
  type FactoryOutcomeGroup,
  type FactoryOutcomesResponse,
  type FactoryOutcomesWindow,
} from '@funny/shared/contracts/factory-outcomes';
import { BarChart3 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useFactoryOutcomes } from '@/data/factory/hooks';
import { formatActionDuration } from '@/lib/github-actions';

const DASH = '—';
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

function formatFlowVersion(group: FactoryOutcomeGroup): string {
  if (!group.flowVersion) return DASH;
  return FULL_SHA_RE.test(group.flowVersion) ? group.flowVersion.slice(0, 7) : group.flowVersion;
}

function formatVerdicts(verdicts: Record<string, number> | null): string {
  if (!verdicts) return DASH;
  const entries = Object.entries(verdicts);
  if (entries.length === 0) return DASH;
  return entries.map(([label, count]) => `${label}: ${count}`).join(', ');
}

function formatFirstReview(group: FactoryOutcomeGroup): string {
  if (group.verdicts) return formatVerdicts(group.verdicts);
  if (group.firstReviewPassRate === null || group.firstReviewPassed === null) return DASH;
  return `${Math.round(group.firstReviewPassRate * 100)}% (${group.firstReviewPassed}/${group.firstReviewTotal})`;
}

/** A cost in USD, or a dash when none is recorded. */
function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) return DASH;
  return `$${value < 10 ? value.toFixed(2) : value.toFixed(1)}`;
}

/** Mean waits for a person per run, over the runs with a gate record. */
function formatPersonWaits(group: FactoryOutcomeGroup): string {
  if (group.meanPersonWaits == null) return DASH;
  return `${group.meanPersonWaits.toFixed(1)} (${group.personWaitRuns ?? 0})`;
}

function formatDurationOrDash(ms: number | null): string {
  return ms === null ? DASH : formatActionDuration(ms);
}

function OutcomeGroupRow({
  group,
  scorerNames,
}: {
  group: FactoryOutcomeGroup;
  scorerNames: readonly string[];
}) {
  const { t } = useTranslation();
  const scoreByName = new Map((group.scores ?? []).map((s) => [s.scorerName, s]));
  return (
    <tr className="hover:bg-muted/30" data-testid="factory-outcomes-row">
      <td className="text-foreground px-3 py-2 font-medium">
        <Badge variant="outline">{group.step}</Badge>
      </td>
      <td className="text-foreground px-3 py-2">
        {group.provider ? (
          <span>
            {group.provider}
            {group.model ? <span className="text-muted-foreground"> / {group.model}</span> : null}
          </span>
        ) : (
          <span className="text-muted-foreground italic">
            {t('factoryView.outcomes.notRecorded', 'Not recorded')}
          </span>
        )}
      </td>
      <td className="text-muted-foreground px-3 py-2 font-mono">
        <span>{formatFlowVersion(group)}</span>
        {group.flowSource === 'built-in' ? (
          <span className="text-muted-foreground ml-1.5 font-sans text-xs">
            ({t('factoryView.outcomes.builtIn', 'built-in')})
          </span>
        ) : null}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{group.runs}</td>
      <td className="px-3 py-2 text-right tabular-nums">{formatFirstReview(group)}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        {group.meanAgentFixes === null ? DASH : group.meanAgentFixes.toFixed(1)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {group.ciRedRounds === null ? DASH : group.ciRedRounds}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {group.mergedRuns === null ? DASH : group.mergedRuns}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {formatDurationOrDash(group.medianStepDurationMs)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {formatDurationOrDash(group.medianTimeToMergeMs)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums" data-testid="factory-outcomes-cost">
        {formatUsd(group.costTotalUsd)}
        {group.withCost ? (
          <span className="text-muted-foreground ml-1">({group.withCost})</span>
        ) : null}
      </td>
      <td className="px-3 py-2 text-right tabular-nums" data-testid="factory-outcomes-cost-mean">
        {formatUsd(group.costMeanUsd)}
      </td>
      <td
        className="px-3 py-2 text-right tabular-nums"
        data-testid="factory-outcomes-cost-per-merged"
      >
        {formatUsd(group.costPerMergedRunUsd)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums" data-testid="factory-outcomes-person-waits">
        {formatPersonWaits(group)}
      </td>
      <td
        className="px-3 py-2 text-right tabular-nums"
        data-testid="factory-outcomes-person-wait-time"
      >
        {formatDurationOrDash(group.medianPersonWaitMs ?? null)}
      </td>
      <td
        className="px-3 py-2 text-right tabular-nums"
        data-testid="factory-outcomes-merged-unattended"
      >
        {group.mergedWithoutPerson == null || group.mergedRuns === null
          ? DASH
          : `${group.mergedWithoutPerson}/${group.mergedRuns}`}
      </td>
      {scorerNames.map((name) => {
        const summary = scoreByName.get(name);
        return (
          <td key={name} className="px-3 py-2 text-right tabular-nums">
            {summary && summary.scored > 0 ? `${summary.passed}/${summary.scored}` : DASH}
          </td>
        );
      })}
    </tr>
  );
}

export function FactoryOutcomeBreakdownTable({
  data,
  windowDays,
  onWindowChange,
  isLoading = false,
  isError = false,
}: {
  data: FactoryOutcomesResponse | undefined;
  windowDays: FactoryOutcomesWindow;
  onWindowChange: (windowDays: FactoryOutcomesWindow) => void;
  isLoading?: boolean;
  isError?: boolean;
}) {
  const { t } = useTranslation();
  const scorerNames = [
    ...new Set((data?.groups ?? []).flatMap((g) => (g.scores ?? []).map((s) => s.scorerName))),
  ].sort();

  return (
    <div className="space-y-3" data-testid="factory-outcomes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {data && data.totalRuns > 0
            ? t('factoryView.outcomes.summary', '{{count}} runs in the last {{days}} days', {
                count: data.totalRuns,
                days: windowDays,
              })
            : t(
                'factoryView.outcomes.subtitle',
                'Grouped by step, model and flow version across all runs in the window',
              )}
        </p>
        <ToggleGroup
          size="sm"
          variant="outline"
          value={[String(windowDays)]}
          onValueChange={([value]) => {
            const parsed = Number(value);
            if (parsed === 7 || parsed === 30 || parsed === 90) {
              onWindowChange(parsed);
            }
          }}
          aria-label={t('factoryView.outcomes.windowLabel', 'Outcome window')}
          data-testid="factory-outcomes-window"
        >
          {FACTORY_OUTCOMES_WINDOWS.map((days) => (
            <ToggleGroupItem
              key={days}
              value={String(days)}
              data-testid={`factory-outcomes-window-${days}`}
            >
              {t('factoryView.outcomes.daysShort', '{{days}}d', { days })}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {isLoading ? (
        <LoadingState testId="factory-outcomes-loading" />
      ) : isError ? (
        <EmptyState
          fill={false}
          padding="md"
          title={t('factoryView.outcomes.error', 'Could not load outcome breakdown')}
          testId="factory-outcomes-error"
        />
      ) : !data || data.groups.length === 0 ? (
        <EmptyState
          fill={false}
          padding="md"
          icon={BarChart3}
          title={t('factoryView.outcomes.empty', 'No factory runs in the last {{days}} days', {
            days: windowDays,
          })}
          testId="factory-outcomes-empty"
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs" data-testid="factory-outcomes-table">
              <thead className="border-border bg-muted/40 text-muted-foreground border-b">
                <tr>
                  <th className="px-3 py-2 font-medium">
                    {t('factoryView.outcomes.col.step', 'Step')}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t('factoryView.outcomes.col.agent', 'Agent')}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t('factoryView.outcomes.col.flow', 'Flow version')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.runs', 'Runs')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.review', 'First review / verdicts')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.fixes', 'Mean fixes')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.ciRed', 'Red CI')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.merged', 'Merged')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.stepTime', 'Median step')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.toMerge', 'Median to merge')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.cost', 'Cost (with cost)')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.costMean', 'Per run')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.costPerMerged', 'Per merged run')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.personWaits', 'Waits for a person')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.personWaitTime', 'Median wait')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('factoryView.outcomes.col.mergedUnattended', 'Merged, nobody acted')}
                  </th>
                  {scorerNames.map((name) => (
                    <th key={name} className="px-3 py-2 text-right font-medium">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {data.groups.map((group) => {
                  const rowKey = `${group.step}:${group.provider ?? 'unrecorded'}:${group.model ?? 'unrecorded'}:${group.flowSource ?? 'none'}:${group.flowVersion ?? 'none'}`;
                  return <OutcomeGroupRow key={rowKey} group={group} scorerNames={scorerNames} />;
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

export function FactoryOutcomeBreakdown({ projectId }: { projectId: string }) {
  const [windowDays, setWindowDays] = useState<FactoryOutcomesWindow>(30);
  const { data, isLoading, isError } = useFactoryOutcomes(projectId, windowDays);
  return (
    <FactoryOutcomeBreakdownTable
      data={data}
      windowDays={windowDays}
      onWindowChange={setWindowDays}
      isLoading={isLoading}
      isError={isError}
    />
  );
}
