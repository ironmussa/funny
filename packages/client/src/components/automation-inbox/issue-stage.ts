/**
 * Where the issues an automation run opened are in the factory, in the words
 * of the factory's board.
 */
import type { AutomationIssueFactoryRun, AutomationRunIssue } from '@funny/shared';
import { isFactoryRunEnded } from '@funny/shared/contracts/factory-run-vocabulary';
import type { TFunction } from 'i18next';

import {
  type FactoryBoardColumnId,
  factoryRunColumn,
} from '@/components/factory-board/board-columns';
import { factoryRunStateTone } from '@/components/factory-board/run-state-chip';
import type { LabelBadgeTone } from '@/components/ui/label-badge';
import { factoryRunStateLabel } from '@/lib/factory-run-labels';

interface IssueStage {
  label: string;
  tone: LabelBadgeTone;
}

type Place = FactoryBoardColumnId | 'not_in_factory';

/**
 * What the user should know first: what waits for them, then what moves (the
 * furthest along first), then what nobody sent, then what is finished.
 */
const FIRST_TOLD: readonly Place[] = [
  'needs_person',
  'delivery',
  'merge',
  'review',
  'pr',
  'implementing',
  'triage',
  'queue',
  'on_hold',
  'not_in_factory',
  'done',
];

function placeOf(factory: AutomationIssueFactoryRun | null): Place {
  if (!factory) return 'not_in_factory';
  return factory.delivery ? 'delivery' : factoryRunColumn(factory);
}

/** Its board column, or how it ended: "Done" alone does not say it merged. */
function stageOf(
  t: TFunction,
  titles: Record<FactoryBoardColumnId, string>,
  factory: AutomationIssueFactoryRun | null,
): IssueStage {
  const place = placeOf(factory);
  if (!factory || place === 'not_in_factory') {
    return { label: t('automationInbox.notInFactory', 'Not in factory'), tone: 'neutral' };
  }
  if (place === 'delivery') return { label: titles.delivery, tone: 'info' };
  return {
    label: isFactoryRunEnded(factory.state)
      ? factoryRunStateLabel(t, factory.state)
      : titles[place],
    tone: factoryRunStateTone(factory.state),
  };
}

/** Issues at one stage; `stage` is null when the server did not say where they are. */
interface IssueGroup {
  stage: IssueStage | null;
  issues: AutomationRunIssue[];
}

/** The run's issues by stage, the one to tell about first at the start. */
export function issuesByStage(
  t: TFunction,
  titles: Record<FactoryBoardColumnId, string>,
  issues: readonly AutomationRunIssue[],
): IssueGroup[] {
  const rank = ({ factory }: AutomationRunIssue) =>
    factory === undefined ? FIRST_TOLD.length : FIRST_TOLD.indexOf(placeOf(factory));
  const groups = new Map<string | null, IssueGroup>();
  for (const issue of issues.toSorted((a, b) => rank(a) - rank(b) || a.number - b.number)) {
    const stage = issue.factory === undefined ? null : stageOf(t, titles, issue.factory);
    const key = stage?.label ?? null;
    const group = groups.get(key) ?? { stage, issues: [] };
    group.issues.push(issue);
    groups.set(key, group);
  }
  return [...groups.values()];
}
