import type { AnalyticsOverview } from '@funny/shared/contracts/analytics';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

const colors = ['#3b82f6', '#22c55e', '#a78bfa', '#f59e0b', '#ef4444', '#06b6d4'];
const dayMs = 86400000;

function series(
  rows: AnalyticsOverview['dailyByModel'],
  metric: 'cost' | 'count',
  start: string,
  end: string,
) {
  const totals = new Map<string, { name: string; key: string; color: string; value: number }>();
  const days = new Map<string, Record<string, number>>();
  // The server returns local calendar dates. Step in UTC to avoid DST gaps.
  for (let time = Date.parse(start); time <= Date.parse(end); time += dayMs) {
    days.set(new Date(time).toISOString().slice(0, 10), {});
  }
  for (const row of rows) {
    const model = totals.get(row.model) ?? {
      name: row.model,
      key: `model${totals.size}`,
      color: colors[totals.size] ?? `hsl(${(totals.size * 137.5) % 360} 65% 55%)`,
      value: 0,
    };
    model.value += row[metric];
    totals.set(row.model, model);
    const day = days.get(row.date) ?? {};
    day[model.key] = row[metric];
    days.set(row.date, day);
  }
  const models = Array.from(totals.values()).sort((a, b) => b.value - a.value);
  const data = Array.from(days, ([date, values]) => ({ date, ...values })).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  return { models, data };
}

function localDate(instant: string) {
  return new Date(Date.parse(instant) - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

export function ModelCharts({
  overview,
  allTime,
}: {
  overview: AnalyticsOverview;
  allTime: boolean;
}) {
  const { t } = useTranslation();
  const [metric, setMetric] = useState<'cost' | 'count'>(overview.totalCost > 0 ? 'cost' : 'count');
  const money = metric === 'cost';
  const start = allTime ? overview.dailyByModel[0].date : localDate(overview.timeRange.start);
  const { models, data } = series(
    overview.dailyByModel,
    metric,
    start,
    localDate(overview.timeRange.end),
  );
  const format = (value: number) => (money ? '$' + value.toFixed(4) : String(value));
  const max = models[0].value || 1;

  return (
    <section
      className="border-border space-y-4 rounded-lg border p-5"
      data-testid="analytics-model-charts"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {money ? t('analytics.dailyCost') : t('analytics.dailyThreads')}
        </h3>
        {overview.totalCost > 0 && (
          <Tabs
            value={metric}
            onValueChange={(value) => setMetric(value === 'cost' ? 'cost' : 'count')}
          >
            <TabsList size="sm">
              <TabsTrigger value="cost">{t('analytics.cost')}</TabsTrigger>
              <TabsTrigger value="count">{t('analytics.tasksCreated')}</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
      </div>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 3" />
          <XAxis
            dataKey="date"
            tickFormatter={(date: string) => date.slice(5).split('-').reverse().join('/')}
            minTickGap={18}
            fontSize="0.6875rem"
            tickLine={false}
            axisLine={false}
            stroke="hsl(var(--muted-foreground))"
          />
          <YAxis
            allowDecimals={money}
            tickFormatter={(value: number) => (money ? '$' + value : String(value))}
            fontSize="0.6875rem"
            tickLine={false}
            axisLine={false}
            stroke="hsl(var(--muted-foreground))"
          />
          <Tooltip
            formatter={(value) => format(Number(value))}
            cursor={{ fill: 'hsl(var(--muted))' }}
            contentStyle={{
              background: 'hsl(var(--popover))',
              border: '1px solid hsl(var(--border))',
              borderRadius: 6,
              fontSize: '0.75rem',
            }}
          />
          {models.map((model) => (
            <Bar
              key={model.key}
              stackId="day"
              dataKey={model.key}
              name={model.name}
              fill={model.color}
              maxBarSize={40}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
      <h3 className="text-sm font-semibold">
        {money ? t('analytics.modelCost') : t('analytics.modelThreads')}
      </h3>
      <ul className="space-y-3">
        {models.map((model) => (
          <li key={model.key} className="space-y-1 text-xs">
            <div className="flex justify-between gap-3">
              <span className="min-w-0 break-all">{model.name}</span>
              <span className="tabular-nums">{format(model.value)}</span>
            </div>
            <svg aria-hidden="true" className="bg-muted h-2 w-full rounded-full">
              <rect
                width={`${(100 * model.value) / max}%`}
                height="100%"
                rx="4"
                fill={model.color}
              />
            </svg>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">{t('analytics.modelAttribution')}</p>
    </section>
  );
}
