import { useTranslation } from 'react-i18next';

import type { FactoryBoardColumnId } from './board-columns';

/** Each board column's title, shared by the board, its column picker and the automation inbox. */
export function useFactoryBoardColumnTitles(): Record<FactoryBoardColumnId, string> {
  const { t } = useTranslation();
  return {
    queue: t('factoryBoard.column.queue', 'Queue'),
    triage: t('factoryBoard.column.triage', 'Triage'),
    implementing: t('factoryBoard.column.implementing', 'Implementing'),
    pr: t('factoryBoard.column.pr', 'PR · Proof · CI'),
    review: t('factoryBoard.column.review', 'Review'),
    merge: t('factoryBoard.column.merge', 'Merging'),
    delivery: t('factoryBoard.column.delivery', 'Delivery'),
    needs_person: t('factoryBoard.column.needsPerson', 'Needs a person'),
    on_hold: t('factoryBoard.column.onHold', 'On hold'),
    done: t('factoryBoard.column.done', 'Done'),
  };
}
