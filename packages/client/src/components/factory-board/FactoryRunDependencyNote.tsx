/**
 * What a run waits on and what waits on it, for a board card and the run's
 * detail panel: "Stuck behind #434: <why>" in the warning color when its
 * blocker needs a person, and "Blocks #435, #437 · then #436" on the blocker.
 * Each issue opens its run. On a card it is a chip on the footer line (beside
 * the PR and the issue) with the note in its tooltip.
 */
import { AlertTriangle, Link2 } from 'lucide-react';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

import { GIT_STAT_CHIP_CLASS } from '@/components/git/GitStatChip';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { cn } from '@/lib/utils';

import {
  type FactoryRunDependencyLookup,
  isFactoryRunStuck,
  shortFactoryReason,
} from './run-dependencies';
import { factoryRunWaitingText } from './run-waiting';

interface Props {
  run: FactoryQueueRun;
  dependencies: FactoryRunDependencyLookup;
  /** Opens another run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
  testIdPrefix: string;
}

function IssueLinks({
  issues,
  factoryId,
  dependencies,
  onSelect,
  testIdPrefix,
}: {
  issues: number[];
  factoryId: string;
  dependencies: FactoryRunDependencyLookup;
  onSelect: (run: FactoryQueueRun) => void;
  testIdPrefix: string;
}) {
  return (
    <>
      {issues.map((issue, index) => {
        const target = dependencies.runOf(factoryId, issue);
        return (
          <Fragment key={issue}>
            {index > 0 && ', '}
            {target ? (
              <button
                type="button"
                className="hover:text-foreground font-medium underline-offset-2 hover:underline"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(target);
                }}
                data-testid={`${testIdPrefix}-issue-${issue}`}
              >
                #{issue}
              </button>
            ) : (
              <span className="font-medium">#{issue}</span>
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** What the note says about one run; null when it waits on no stuck blocker and blocks nothing. */
function useDependencyNote(run: FactoryQueueRun, dependencies: FactoryRunDependencyLookup) {
  const { t } = useTranslation();
  const { blockedBy, blocks, blocksLater } = dependencies.of(run);
  const stuckBlockers = blockedBy.filter((blocker) => blocker.stuck);
  if (stuckBlockers.length === 0 && blocks.length === 0) return null;
  const firstStuck = stuckBlockers[0]?.run;
  const stuckWhy = firstStuck ? factoryRunWaitingText(t, firstStuck) : null;
  return {
    stuckBlockers: stuckBlockers.map((blocker) => blocker.issue),
    stuckReason: stuckWhy
      ? shortFactoryReason(stuckWhy)
      : t('factoryBoard.deps.needsPerson', 'it needs a person'),
    blocks,
    blocksLater,
    holding: isFactoryRunStuck(run),
  };
}

type DependencyNote = NonNullable<ReturnType<typeof useDependencyNote>>;

function DependencyLines({
  note,
  run,
  dependencies,
  onSelect,
  testIdPrefix,
  plain = false,
}: Props & {
  note: DependencyNote;
  /** In a tooltip: the tooltip's own text color, as every other chip's tooltip. */
  plain?: boolean;
}) {
  const { t } = useTranslation();
  const links = { factoryId: run.factoryId, dependencies, onSelect, testIdPrefix };
  return (
    <>
      {note.stuckBlockers.length > 0 && (
        <p
          className={cn('flex items-start gap-1', !plain && 'text-status-warning')}
          data-testid={`${testIdPrefix}-stuck-behind`}
        >
          <AlertTriangle className="icon-xs mt-0.5 shrink-0" />
          <span className="min-w-0">
            {t('factoryBoard.deps.stuckBehind', 'Stuck behind')}{' '}
            <IssueLinks issues={note.stuckBlockers} {...links} />
            {': '}
            {note.stuckReason}
          </span>
        </p>
      )}
      {note.blocks.length > 0 && (
        <p
          className={cn(
            'flex items-start gap-1',
            !plain && (note.holding ? 'text-status-warning' : 'text-muted-foreground'),
          )}
          data-testid={`${testIdPrefix}-blocks`}
        >
          <Link2 className="icon-xs mt-0.5 shrink-0" />
          <span className="min-w-0">
            {t('factoryBoard.deps.blocks', 'Blocks')} <IssueLinks issues={note.blocks} {...links} />
            {note.blocksLater.length > 0 && (
              <>
                {' · '}
                {t('factoryBoard.deps.then', 'then')}{' '}
                <IssueLinks issues={note.blocksLater} {...links} />
              </>
            )}
          </span>
        </p>
      )}
    </>
  );
}

/** The note as lines of text (the run's detail panel). */
export function FactoryRunDependencyNote(props: Props) {
  const note = useDependencyNote(props.run, props.dependencies);
  if (!note) return null;
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid={props.testIdPrefix}>
      <DependencyLines note={note} {...props} />
    </div>
  );
}

/**
 * The note as a chip on a card's footer line, like the issue and git stat
 * chips beside it (subtle background, icon and count, tooltip on top): a
 * warning triangle and the blockers it is stuck behind, else a link and the
 * runs it holds up (in the warning color while it waits on a person).
 */
export function FactoryRunDependencyIcon(props: Props) {
  const { t } = useTranslation();
  const note = useDependencyNote(props.run, props.dependencies);
  if (!note) return null;
  const stuck = note.stuckBlockers.length > 0;
  const Icon = stuck ? AlertTriangle : Link2;
  const count = stuck ? note.stuckBlockers.length : note.blocks.length + note.blocksLater.length;
  return (
    <Badge variant="subtle" size="stat-group" weight="normal" corners="square">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            role="img"
            aria-label={
              stuck
                ? t('factoryBoard.deps.stuckBehind', 'Stuck behind')
                : t('factoryBoard.deps.blocks', 'Blocks')
            }
            className={cn(
              GIT_STAT_CHIP_CLASS,
              stuck || note.holding ? 'text-status-warning' : 'text-muted-foreground',
            )}
            data-testid={props.testIdPrefix}
          >
            <Icon className="icon-sm" aria-hidden="true" />
            <span className="font-mono">{count}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          <div className="flex flex-col gap-1">
            <DependencyLines note={note} plain {...props} />
          </div>
        </TooltipContent>
      </Tooltip>
    </Badge>
  );
}
