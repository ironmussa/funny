/**
 * The factory's health (openspec factory-run-detail, D4 and D5): figures over
 * every listed run (the filters do not change them), shown in the view's
 * analytics layout, and a banner for each project whose factory is paused (by
 * an incident, or by its member's account usage limit), starts nothing new
 * because of that account's 5-hour usage, or is blocked (why it
 * cannot run: e.g. sandboxes cannot install the runner), shown above every layout.
 */
import { isUsageHoldReason } from '@funny/shared/contracts/factory';
import { Activity, Check, GitMerge, PauseCircle, Timer, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MetricCard } from '@/components/analytics/MetricCard';
import {
  incidentPauses,
  ProjectFactoryIncident,
} from '@/components/general-settings-project/ProjectFactoryIncident';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useFactorySettings } from '@/data/factory/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { formatActionDuration } from '@/lib/github-actions';

import { summarizeFactoryHealth } from './factory-health';
import { FactoryAccountLimitBanner } from './FactoryAccountLimitBanner';
import { FactoryAccountUsageBanner } from './FactoryAccountUsageBanner';

const DASH = '—';

export function FactoryHealthStats({ runs, now }: { runs: FactoryQueueRun[]; now: number }) {
  const { t } = useTranslation();
  if (runs.length === 0) return null;
  const health = summarizeFactoryHealth(runs, now);
  const rate = health.firstPassReviewRate;
  const toMerge = health.medianToMergeMs;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="factory-view-health">
      <MetricCard
        title={t('factoryView.health.inFlight', 'In flight')}
        value={health.inFlight}
        icon={<Activity className="icon-sm" />}
        color="blue"
        valueTestId="factory-view-health-in-flight"
      />
      <MetricCard
        title={t('factoryView.health.needsPerson', 'Need a person')}
        value={health.needsPerson}
        icon={<UserRound className="icon-sm" />}
        color="amber"
        valueTestId="factory-view-health-needs-person"
      />
      <MetricCard
        title={t('factoryView.health.mergedDay', 'Merged, 24 h')}
        value={health.mergedLastDay}
        icon={<GitMerge className="icon-sm" />}
        color="green"
        valueTestId="factory-view-health-merged-day"
      />
      <MetricCard
        title={t('factoryView.health.firstPass', 'First review passed, 7 d')}
        value={rate === null ? DASH : `${Math.round(rate * 100)}%`}
        icon={<Check className="icon-sm" />}
        color="violet"
        valueTestId="factory-view-health-first-pass"
      />
      <MetricCard
        title={t('factoryView.health.mergeHolds', 'Merge holds, 7 d')}
        value={health.mergeHolds}
        icon={<PauseCircle className="icon-sm" />}
        color="red"
        valueTestId="factory-view-health-merge-holds"
      />
      <MetricCard
        title={t('factoryView.health.toMerge', 'Median to merge, 7 d')}
        value={toMerge === null ? DASH : formatActionDuration(toMerge)}
        icon={<Timer className="icon-sm" />}
        color="gray"
        valueTestId="factory-view-health-to-merge"
      />
    </div>
  );
}

function ProjectIncidentBanner({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const settings = useFactorySettings(projectId);
  if (!settings) return null;
  const { accountLimit, blockedReason, incident, usageHold } = settings;
  // The pauses and the usage hold say why themselves: any other reason is a factory that cannot run.
  const cannotRun = !incidentPauses(incident) && !accountLimit && !isUsageHoldReason(blockedReason);
  return (
    <>
      {accountLimit && (
        <FactoryAccountLimitBanner
          projectId={projectId}
          accountLimit={accountLimit}
          testIdPrefix={`factory-view-account-limit-${projectId}`}
        />
      )}
      {usageHold && (
        <FactoryAccountUsageBanner
          usageHold={usageHold}
          testId={`factory-view-account-usage-${projectId}`}
        />
      )}
      {incident && (
        <ProjectFactoryIncident
          projectId={projectId}
          incident={incident}
          testIdPrefix={`factory-view-incident-${projectId}`}
        />
      )}
      {cannotRun && blockedReason && (
        <Alert
          variant="destructive"
          className="mx-4 my-2 w-auto"
          data-testid={`factory-view-blocked-${projectId}`}
        >
          <AlertDescription>
            <span className="font-medium">
              {t('factoryView.blockedTitle', 'The factory cannot run')}
            </span>
            {': '}
            {blockedReason}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

/**
 * The banners of each project whose factory is paused (by an open incident, or by
 * its member's account usage limit), held by that account's usage, or blocked: the projects with listed runs,
 * and the one project picked (a factory blocked from the start has no runs to
 * list).
 */
export function FactoryIncidentBanners({
  runs,
  projectId,
}: {
  runs: FactoryQueueRun[];
  projectId?: string | null;
}) {
  const projectIds = [
    ...new Set([...runs.map((run) => run.projectId), ...(projectId ? [projectId] : [])]),
  ];
  return (
    <>
      {projectIds.map((projectId) => (
        <ProjectIncidentBanner key={projectId} projectId={projectId} />
      ))}
    </>
  );
}
