import type { TFunction } from 'i18next';
/**
 * What a run waits on and what waits on it, for a board card and the run's
 * detail panel, in the factory's words (`factoryWaitVerb`): "Waiting for #604
 * · same files" on a run that waits, "Stuck behind #434: <why>" in the warning
 * color when its blocker needs a person; on the other side "Holds up #435,
 * #437 · then #436", or "Blocks …" while the run itself needs a person.
 * Each issue opens its run. On a card it is a chip on the footer line (beside
 * the PR and the issue) with the note in its tooltip.
 */
import { AlertTriangle, Link2 } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { GIT_STAT_CHIP_CLASS, GitStatBadge } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { factoryWaitCause } from '@/lib/factory-run-labels';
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
  // Its blockers still moving: the run waits, the same "Waiting for" as its label.
  const waitingFor = stuckBlockers.length > 0 ? [] : blockedBy.map((blocker) => blocker.issue);
  if (stuckBlockers.length === 0 && waitingFor.length === 0 && blocks.length === 0) return null;
  const firstStuck = stuckBlockers[0]?.run;
  const stuckWhy = firstStuck ? factoryRunWaitingText(t, firstStuck) : null;
  return {
    stuckBlockers: stuckBlockers.map((blocker) => blocker.issue),
    waitingFor,
    waitingCause: run.waitReason ? factoryWaitCause(t, run.waitReason.kind) : null,
    stuckReason: stuckWhy
      ? shortFactoryReason(stuckWhy)
      : t('factoryBoard.deps.needsPerson', 'it needs a person'),
    blocks,
    blocksLater,
    holding: isFactoryRunStuck(run),
  };
}

type DependencyNote = NonNullable<ReturnType<typeof useDependencyNote>>;

/** One line of the note: its icon, its color (none in a tooltip), its text. */
function DependencyLine({
  icon: Icon,
  tone,
  testId,
  compact = false,
  children,
}: {
  icon: typeof Link2;
  tone: string | false;
  testId: string;
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <p className={cn('flex items-start gap-1', tone)} data-testid={testId}>
      <Icon className="icon-xs mt-0.5 shrink-0" />
      <span className={cn('min-w-0', compact && 'line-clamp-2')}>{children}</span>
    </p>
  );
}

/** "Blocks" while the run itself needs a person (nothing moves), else "Holds up". */
const holdWord = (t: TFunction, note: DependencyNote) =>
  note.holding
    ? t('factoryBoard.deps.blocks', 'Blocks')
    : t('factoryBoard.deps.holdsUp', 'Holds up');

function DependencyLines({
  note,
  run,
  dependencies,
  onSelect,
  testIdPrefix,
  plain = false,
  compact = false,
}: Props & {
  note: DependencyNote;
  /** In a tooltip: the tooltip's own text color, as every other chip's tooltip. */
  plain?: boolean;
  /** On a card: two lines at most for each. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const links = { factoryId: run.factoryId, dependencies, onSelect, testIdPrefix };
  const muted = !plain && 'text-muted-foreground';
  const warning = !plain && 'text-status-warning';
  return (
    <>
      {note.stuckBlockers.length > 0 && (
        <DependencyLine
          icon={AlertTriangle}
          tone={warning}
          compact={compact}
          testId={`${testIdPrefix}-stuck-behind`}
        >
          {t('factoryBoard.deps.stuckBehind', 'Stuck behind')}{' '}
          <IssueLinks issues={note.stuckBlockers} {...links} />
          {': '}
          {note.stuckReason}
        </DependencyLine>
      )}
      {note.waitingFor.length > 0 && (
        <DependencyLine
          icon={Link2}
          tone={muted}
          compact={compact}
          testId={`${testIdPrefix}-waiting-for`}
        >
          {t('factoryBoard.deps.waitingFor', 'Waiting for')}{' '}
          <IssueLinks issues={note.waitingFor} {...links} />
          {note.waitingCause && ` · ${note.waitingCause}`}
        </DependencyLine>
      )}
      {note.blocks.length > 0 && (
        <DependencyLine
          icon={Link2}
          tone={note.holding ? warning : muted}
          compact={compact}
          testId={`${testIdPrefix}-blocks`}
        >
          {holdWord(t, note)} <IssueLinks issues={note.blocks} {...links} />
          {note.blocksLater.length > 0 && (
            <>
              {' · '}
              {t('factoryBoard.deps.then', 'then')}{' '}
              <IssueLinks issues={note.blocksLater} {...links} />
            </>
          )}
        </DependencyLine>
      )}
    </>
  );
}

/** What the card's chip shows: the first of stuck behind, waiting for, holds up. */
function chipOf(t: TFunction, note: DependencyNote) {
  if (note.stuckBlockers.length > 0) {
    return {
      stuck: true,
      count: note.stuckBlockers.length,
      label: t('factoryBoard.deps.stuckBehind', 'Stuck behind'),
    };
  }
  if (note.waitingFor.length > 0) {
    return {
      stuck: false,
      count: note.waitingFor.length,
      label: t('factoryBoard.deps.waitingFor', 'Waiting for'),
    };
  }
  return {
    stuck: false,
    count: note.blocks.length + note.blocksLater.length,
    label: holdWord(t, note),
  };
}

/** The note as lines of text: the run's detail panel, and (`compact`) the phases board's card. */
export function FactoryRunDependencyNote({
  compact = false,
  ...props
}: Props & { compact?: boolean }) {
  const found = useDependencyNote(props.run, props.dependencies);
  // The card's own chip already says "Waiting for #N to merge" for a stacked run.
  const said = compact && props.run.activeWait?.kind === 'blocker';
  const note = found && said ? { ...found, waitingFor: [] } : found;
  if (!note || note.stuckBlockers.length + note.waitingFor.length + note.blocks.length === 0) {
    return null;
  }
  return (
    <div
      className={cn('flex flex-col', compact ? 'gap-0.5 text-2xs leading-tight' : 'gap-1 text-xs')}
      data-testid={props.testIdPrefix}
    >
      <DependencyLines note={note} compact={compact} {...props} />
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
  const { stuck, count, label } = chipOf(t, note);
  const Icon = stuck ? AlertTriangle : Link2;
  return (
    <GitStatBadge>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            data-chip-main=""
            role="img"
            aria-label={label}
            className={cn(
              GIT_STAT_CHIP_CLASS,
              stuck || note.holding ? 'text-status-warning' : 'text-muted-foreground',
            )}
            data-testid={props.testIdPrefix}
          >
            <Icon className="icon-xs" aria-hidden="true" />
            <span className="font-mono">{count}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          <div className="flex flex-col gap-1">
            <DependencyLines note={note} plain {...props} />
          </div>
        </TooltipContent>
      </Tooltip>
    </GitStatBadge>
  );
}
