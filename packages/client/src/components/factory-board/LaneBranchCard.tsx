/**
 * A branch of a factory lane (its base, its own branch, the branch it finishes
 * into) as a chip whose details show on hover, in the History graph's branch
 * card frame (`BranchDetailCard`): what the branch is to the lane, the lane's state, runs,
 * last sync and pull requests, and the branch on GitHub.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import {
  BranchDetailCard,
  BranchDetailRow,
  BranchGithubButton,
} from '@/components/BranchDetailCard';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { githubBranchUrl } from '@/lib/github-url';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

/** What the branch is to the lane. */
export type LaneBranchRole = 'base' | 'lane' | 'finish';

/** The branch's page on GitHub, or null when the repository is not known. */
export function laneBranchGithubUrl(
  lane: Pick<FactoryQueueLane, 'branch' | 'branchUrl' | 'repoUrl'>,
  branch: string,
): string | null {
  if (branch === lane.branch && lane.branchUrl) return lane.branchUrl;
  return lane.repoUrl ? githubBranchUrl(lane.repoUrl, branch) : null;
}

function PrLink({ href, label, testId }: { href: string | null; label: string; testId: string }) {
  if (!href) return <span className="font-mono">{label}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-mono hover:underline"
      data-testid={testId}
    >
      {label}
      <ExternalLink className="icon-2xs" aria-hidden="true" />
    </a>
  );
}

function LaneBranchDetail({
  lane,
  branch,
  role,
  stateLabel,
  testId,
}: {
  lane: FactoryQueueLane;
  branch: string;
  role: LaneBranchRole;
  stateLabel: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const githubUrl = laneBranchGithubUrl(lane, branch);
  const roleTitle = {
    base: t('factoryView.laneBranchRoleBase', 'Base branch'),
    lane: t('factoryView.laneBranchRoleLane', 'Lane branch'),
    finish: t('factoryView.laneBranchRoleFinish', 'Finishes into'),
  }[role];

  return (
    <BranchDetailCard
      title={roleTitle}
      branch={branch}
      testId={`${testId}-detail`}
      actions={
        githubUrl ? <BranchGithubButton href={githubUrl} testId={`${testId}-github`} /> : null
      }
    >
      <BranchDetailRow label={t('factoryView.laneBranchLane', 'Lane')}>
        <span className="block truncate">{lane.name}</span>
      </BranchDetailRow>
      {role === 'lane' ? (
        <>
          <BranchDetailRow label={t('graph.state', 'State')}>{stateLabel}</BranchDetailRow>
          <BranchDetailRow label={t('factoryView.laneBranchRuns', 'Runs')}>
            {t('factoryView.laneRunCounts', '{{open}} open · {{merged}} merged', {
              open: lane.openRunCount,
              merged: lane.mergedRunCount,
            })}
          </BranchDetailRow>
          <BranchDetailRow label={t('factoryView.laneBranchLastSync', 'Last sync')}>
            {lane.lastSyncedAt
              ? timeAgo(lane.lastSyncedAt, t)
              : t('factoryView.laneNeverSynced', 'No sync recorded')}
          </BranchDetailRow>
          {lane.syncPrNumber !== null && (
            <BranchDetailRow label={t('factoryView.laneBranchSyncPr', 'Sync PR')}>
              <PrLink
                href={lane.syncPrUrl}
                label={`#${lane.syncPrNumber}`}
                testId={`${testId}-sync-pr`}
              />
            </BranchDetailRow>
          )}
          {lane.finishPrNumber !== null && (
            <BranchDetailRow label={t('factoryView.laneBranchFinishPr', 'Final PR')}>
              <PrLink
                href={lane.finishPrUrl}
                label={`#${lane.finishPrNumber}`}
                testId={`${testId}-finish-pr`}
              />
            </BranchDetailRow>
          )}
        </>
      ) : (
        <BranchDetailRow label={t('factoryView.laneBranchRole', 'Role')}>
          {role === 'base'
            ? t(
                'factoryView.laneBranchBaseHint',
                'The lane was cut from this branch and syncs with it.',
              )
            : t(
                'factoryView.laneBranchFinishHint',
                'Finish lane opens a pull request from the lane into this branch.',
              )}
        </BranchDetailRow>
      )}
    </BranchDetailCard>
  );
}

/** A lane's branch chip; hovering it shows the branch's card. */
export function LaneBranchChip({
  lane,
  branch,
  role,
  stateLabel,
  testId,
}: {
  lane: FactoryQueueLane;
  branch: string;
  role: LaneBranchRole;
  /** The lane's state as its chip says it, shown on the lane branch's card. */
  stateLabel: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const githubUrl = laneBranchGithubUrl(lane, branch);
  const chip = <BranchBadge branch={branch} size="xs" tooltip={false} />;
  const triggerClass =
    'focus-visible:ring-ring/70 inline-flex min-w-0 rounded-full outline-hidden focus-visible:ring-1';
  return (
    <HoverCard openDelay={300} closeDelay={100}>
      <HoverCardTrigger asChild>
        {/* The chip opens the branch on GitHub when the repository is known. */}
        {githubUrl ? (
          <a
            href={githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(triggerClass, 'cursor-pointer hover:brightness-90')}
            aria-label={t('factoryView.laneOpenBranchOnGithub', 'Open {{branch}} on GitHub', {
              branch,
            })}
            data-testid={testId}
          >
            {chip}
          </a>
        ) : (
          <button type="button" className={cn(triggerClass, 'cursor-default')} data-testid={testId}>
            {chip}
          </button>
        )}
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" className="w-72">
        <LaneBranchDetail
          lane={lane}
          branch={branch}
          role={role}
          stateLabel={stateLabel}
          testId={testId}
        />
      </HoverCardContent>
    </HoverCard>
  );
}
