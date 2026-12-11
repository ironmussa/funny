/**
 * A lane in the board's Delivery column (openspec factory-delivery, D8):
 * the branch it finishes into, its finish pull request, where its delivery
 * stands, and the runs that merged into it, folded. Its runs are not Done
 * until the lane's own pull request lands.
 */
import type {
  FactoryLaneDeliveryStage,
  FactoryQueueLane,
  FactoryQueueRun,
} from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
import { ChevronDown, ChevronRight, GitMerge, PanelRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';

import { finishLaneWithToasts } from './lane-sync';
import { LaneFinishCommentsNote, LanePrBadge, laneFinishIsOffered } from './LanePrBadge';
import {
  LaneAnalysisThreadLink,
  LaneFinishThreadLink,
  LaneSyncThreadLink,
} from './LaneThreadLinks';

/** A lane's delivery stage as its chip says it. */
interface LaneDeliveryStageBadge {
  tone: LabelBadgeTone;
  label: string;
}

/** The words and color of a lane's delivery stage. */
function laneDeliveryStageBadge(
  stage: FactoryLaneDeliveryStage,
  t: TFunction,
): LaneDeliveryStageBadge {
  switch (stage) {
    case 'collecting':
      return { tone: 'neutral', label: t('factoryBoard.laneDelivery.collecting', 'Collecting') };
    case 'building':
      return {
        tone: 'warning',
        label: t('factoryBoard.laneDelivery.building', 'Building final PR'),
      };
    case 'needs_person':
      return {
        tone: 'danger',
        label: t('factoryBoard.laneDelivery.needsPerson', 'Needs a person'),
      };
    case 'open':
      return { tone: 'info', label: t('factoryBoard.laneDelivery.open', 'PR open') };
    case 'changes_requested':
      return {
        tone: 'danger',
        label: t('factoryBoard.laneDelivery.changesRequested', 'Changes requested'),
      };
  }
}

/** "Finish lane", or "Update pull request" when its finish pull request is open. */
function LaneDeliveryFinish({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (!laneFinishIsOffered(lane)) return null;
  const finish = () => {
    setBusy(true);
    finishLaneWithToasts(lane.projectId, lane, t, () => setBusy(false));
  };
  return (
    <Button
      variant="outline"
      size="xs"
      disabled={busy}
      onClick={finish}
      data-testid={`factory-lane-delivery-finish-${lane.name}`}
    >
      <GitMerge className="icon-xs" />
      {lane.finishPrNumber !== null
        ? t('factoryBoard.laneDelivery.update', 'Update pull request')
        : t('settings.projectFactoryLaneFinish', 'Finish lane')}
    </Button>
  );
}

export function LaneDeliveryCard<R extends FactoryQueueRun>({
  lane,
  runs,
  projectName,
  renderRun,
}: {
  lane: FactoryQueueLane;
  /** The listed runs that merged into the lane, newest first. */
  runs: R[];
  projectName?: string;
  /** Draws one merged run inside the fold (the board's run card). */
  renderRun: (run: R) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const openLanes = useLanesPanelStore((state) => state.setOpen);
  const stage = lane.delivery ? laneDeliveryStageBadge(lane.delivery, t) : null;
  const testId = `factory-lane-delivery-${lane.name}`;
  return (
    <div
      className="bg-card border-border flex flex-col gap-2 rounded-md border p-2.5"
      data-testid={testId}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-sm font-medium">{lane.name}</span>
        {projectName && (
          <span className="text-muted-foreground truncate text-xs">{projectName}</span>
        )}
        {stage && (
          <LabelBadge tone={stage.tone} className="ml-auto" data-testid={`${testId}-stage`}>
            {stage.label}
          </LabelBadge>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
        <BranchBadge branch={lane.branch} size="xs" data-testid={`${testId}-branch`} />
        {lane.resolvedFinishBranch && (
          <>
            <span className="text-muted-foreground">→</span>
            <BranchBadge
              branch={lane.resolvedFinishBranch}
              size="xs"
              data-testid={`${testId}-into`}
            />
          </>
        )}
        {lane.finishPrNumber !== null && (
          <LanePrBadge
            label={t('factoryView.laneBranchFinishPr', 'Final PR')}
            projectId={lane.projectId}
            prNumber={lane.finishPrNumber}
            prUrl={lane.finishPrUrl}
            testId={`${testId}-pr`}
          />
        )}
      </div>
      <LaneFinishCommentsNote comments={lane.finishComments} testId={`${testId}-comments`} />
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <span data-testid={`${testId}-counts`}>
          {t('factoryBoard.laneDelivery.counts', '{{merged}} merged · {{open}} open', {
            merged: lane.mergedRunCount,
            open: lane.openRunCount,
          })}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <LaneSyncThreadLink lane={lane} testId={`${testId}-sync-thread`} />
          <LaneFinishThreadLink lane={lane} testId={`${testId}-finish-thread`} />
          <LaneAnalysisThreadLink lane={lane} testId={`${testId}-analysis-thread`} />
          <LaneDeliveryFinish lane={lane} />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => openLanes(true)}
                aria-label={t('factoryBoard.laneDelivery.openLanes', 'Open the lanes panel')}
                data-testid={`${testId}-open-lanes`}
              >
                <PanelRight className="icon-xs" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {t('factoryBoard.laneDelivery.openLanes', 'Open the lanes panel')}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      {runs.length > 0 && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button
              variant="muted"
              size="xs"
              className="w-full justify-start"
              data-testid={`${testId}-toggle`}
            >
              {open ? <ChevronDown className="icon-xs" /> : <ChevronRight className="icon-xs" />}
              {t('factoryBoard.laneDelivery.runs', '{{count}} merged runs', {
                count: runs.length,
              })}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent data-testid={`${testId}-runs`}>
            <div className="mt-2 flex flex-col gap-2">{runs.map(renderRun)}</div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
