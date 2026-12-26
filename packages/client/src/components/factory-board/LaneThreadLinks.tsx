/**
 * The lane's action buttons shared by the lanes list and the board's Delivery
 * card: an icon-only action, and the links to the threads of the agents
 * syncing the lane and building its final pull request.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import { MessageSquare } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLeftViewPath } from '@/hooks/use-left-view';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { useFactoryViewStore } from '@/stores/factory-view-store';

export const laneKey = (lane: FactoryQueueLane) => `${lane.projectId}:${lane.name}`;

/** An icon-only lane action; its name and any detail are in the tooltip. */
export function LaneActionButton({
  label,
  detail,
  icon,
  busy,
  onClick,
  testId,
}: {
  label: string;
  detail?: string;
  icon: ReactNode;
  busy: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="outline"
          size="icon-xs"
          disabled={busy}
          onClick={onClick}
          aria-label={detail ? `${label}. ${detail}` : label}
          data-testid={testId}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {label}
        {detail && <span className="text-muted-foreground block">{detail}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/** Open an agent's thread of the lane beside the factory. */
function LaneThreadButton({
  lane,
  threadId,
  label,
  attempts,
  testId,
}: {
  lane: FactoryQueueLane;
  threadId: string;
  label: string;
  attempts: number;
  testId: string;
}) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const besideQueue = useLeftViewPath();
  const attempt =
    attempts > 1
      ? t('factoryView.laneSyncAttempt', 'Attempt {{count}}', { count: attempts })
      : undefined;
  return (
    <LaneActionButton
      label={label}
      detail={attempt}
      icon={<MessageSquare className="icon-xs" />}
      busy={false}
      onClick={() => {
        // The thread opens over the board, where the lanes' popup would cover it.
        useFactoryViewStore.getState().setLanesOpen(false);
        navigate(
          besideQueue(
            buildPath(
              getThreadRoute({ id: threadId, projectId: lane.projectId, isScratch: false }),
            ),
          ),
        );
      }}
      testId={testId}
    />
  );
}

/**
 * The thread of the agent syncing the lane (resolving its conflicts), opened
 * beside the factory: where a person goes when the sync needs one.
 */
export function LaneSyncThreadLink({ lane, testId }: { lane: FactoryQueueLane; testId?: string }) {
  const { t } = useTranslation();
  if (!lane.syncThreadId || lane.syncState === 'idle') return null;
  return (
    <LaneThreadButton
      lane={lane}
      threadId={lane.syncThreadId}
      label={t('factoryView.laneSyncThread', 'Open the sync thread')}
      attempts={lane.syncAttempts}
      testId={testId ?? `factory-view-lane-sync-thread-${laneKey(lane)}`}
    />
  );
}

/**
 * The thread of the agent building the lane's final pull request (settling
 * the commits that conflict with the finish branch).
 */
export function LaneFinishThreadLink({
  lane,
  testId,
}: {
  lane: FactoryQueueLane;
  testId?: string;
}) {
  const { t } = useTranslation();
  if (!lane.finishThreadId || lane.finishState === 'idle') return null;
  return (
    <LaneThreadButton
      lane={lane}
      threadId={lane.finishThreadId}
      label={t('factoryView.laneFinishThread', 'Open the thread building the final PR')}
      attempts={0}
      testId={testId ?? `factory-view-lane-finish-thread-${laneKey(lane)}`}
    />
  );
}

/**
 * The thread of the agent analysing the lane's final pull request (it writes
 * the Summary and the Merge Danger of its description), while it runs.
 */
export function LaneAnalysisThreadLink({
  lane,
  testId,
}: {
  lane: FactoryQueueLane;
  testId?: string;
}) {
  const { t } = useTranslation();
  if (!lane.finishAnalysisThreadId || lane.finishPrNumber === null) return null;
  return (
    <LaneThreadButton
      lane={lane}
      threadId={lane.finishAnalysisThreadId}
      label={t('factoryView.laneAnalysisThread', 'Open the thread analysing the final PR')}
      attempts={0}
      testId={testId ?? `factory-view-lane-analysis-thread-${laneKey(lane)}`}
    />
  );
}
