/**
 * A lane's pull request (its sync's, or its final one): what it is for, then
 * the one PR chip of the app, so it opens in funny's PR view like any other.
 */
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
 * Whether a lane's card in Awaiting merge offers "Finish lane" (openspec
 * factory-delivery): where the lanes dock offers it (`readyToFinish`, decided
 * by the server), and, with its finish pull request already open, when the
 * lane is at rest with no run open: pressing it rebuilds that same pull request.
 */
export const laneFinishIsOffered = (lane: {
  state: string;
  syncState: string;
  finishState: string;
  finishPrNumber: number | null;
  openRunCount: number;
  readyToFinish: boolean;
}): boolean =>
  lane.readyToFinish ||
  (lane.finishPrNumber !== null &&
    lane.state === 'active' &&
    lane.syncState === 'idle' &&
    lane.finishState !== 'resolving' &&
    lane.openRunCount === 0);
