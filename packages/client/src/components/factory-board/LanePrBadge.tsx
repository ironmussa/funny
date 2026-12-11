/**
 * A lane's pull request (its sync's, or its final one): what it is for, then
 * the one PR chip of the app, so it opens in funny's PR view like any other.
 */
import { useTranslation } from 'react-i18next';

import { PRBadge } from '@/components/PRBadge';
import type { PRState } from '@/lib/git-icons';

export function LanePrBadge({
  label,
  projectId,
  prNumber,
  prUrl,
  prState = 'OPEN',
  testId,
}: {
  label: string;
  projectId: string;
  prNumber: number;
  prUrl: string | null;
  prState?: PRState;
  testId: string;
}) {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-1.5">
      {label}
      <PRBadge
        prNumber={prNumber}
        prState={prState}
        prUrl={prUrl ?? undefined}
        projectId={projectId}
        data-testid={testId}
      />
    </span>
  );
}

/**
 * Whether "Sync with base" is worth offering: not while the lane's final pull
 * request is open or being built, when merging the base into the lane no
 * longer serves a run. A sync that is stuck keeps its retry.
 */
export const laneSyncIsOffered = (lane: {
  syncState: string;
  finishState: string;
  finishPrNumber: number | null;
}): boolean =>
  lane.syncState !== 'idle' || (lane.finishPrNumber === null && lane.finishState !== 'resolving');

/**
 * Whether a lane's card in Delivery offers "Finish lane" (openspec
 * factory-delivery): where the lanes dock offers it (`readyToFinish`, decided
 * by the server), and, with its finish pull request already open, when the
 * lane is at rest with no run open and a run merged since the pull request was
 * built: pressing it rebuilds that same pull request.
 */
export const laneFinishIsOffered = (lane: {
  state: string;
  syncState: string;
  finishState: string;
  finishPrNumber: number | null;
  openRunCount: number;
  readyToFinish: boolean;
  finishUpToDate: boolean;
}): boolean =>
  lane.readyToFinish ||
  (lane.finishPrNumber !== null &&
    !lane.finishUpToDate &&
    lane.state === 'active' &&
    lane.syncState === 'idle' &&
    lane.finishState !== 'resolving' &&
    lane.openRunCount === 0);

/**
 * What the factory does with the comments on a lane's finish pull request
 * (openspec factory-delivery): how many wait for it, and the follow-up issues
 * it opened for the changes they asked for. Nothing when there is neither.
 */
export function LaneFinishCommentsNote({
  comments,
  testId,
}: {
  comments: { waiting: number; followUps: number[] };
  testId: string;
}) {
  const { t } = useTranslation();
  if (comments.waiting === 0 && comments.followUps.length === 0) return null;
  const parts = [
    comments.waiting > 0
      ? t('factoryBoard.laneDelivery.commentsWaiting', '{{count}} comments waiting', {
          count: comments.waiting,
        })
      : null,
    comments.followUps.length > 0
      ? t('factoryBoard.laneDelivery.followUps', 'Fixing in {{issues}}', {
          issues: comments.followUps.map((issue) => `#${issue}`).join(', '),
        })
      : null,
  ].filter(Boolean);
  return (
    <span className="text-muted-foreground text-xs" data-testid={testId}>
      {parts.join(' · ')}
    </span>
  );
}
