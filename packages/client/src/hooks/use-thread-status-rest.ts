import type { Thread } from '@funny/shared';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { useThreadHasHeldMessage } from '@/data/thread-messages/hooks';
import {
  threadActivityTooltip,
  useThreadActivity,
  type ThreadActivityView,
} from '@/hooks/use-thread-activity';
import { getDisplayThreadStatus, type DisplayThreadStatus } from '@/lib/thread-utils';
import { useRunnerStatusStore } from '@/stores/runner-status-store';
import { isThreadUnread, useThreadReadStore } from '@/stores/thread-read-store';

const BUSY_DISPLAY_STATUSES: ReadonlySet<DisplayThreadStatus> = new Set([
  'running',
  'setting_up',
  'pending',
]);

/**
 * Whether the pin shows the "busy" affordances (no pin, no unread dot). Not once
 * the runner drops: the thread is effectively paused, and the user should be
 * able to pin or notice unread messages meanwhile. A factory run working
 * outside the agent (CI, merge) keeps the thread busy too.
 */
function isPinBusy(displayStatus: DisplayThreadStatus, activity: ThreadActivityView): boolean {
  return BUSY_DISPLAY_STATUSES.has(displayStatus) || activity.activity === 'factory';
}

/** What a thread's status shows at rest, in order: a held message, the pin, the unread dot, the status. */
type StatusRest = 'held' | 'pinned' | 'unread' | 'status';

function statusRest(hasHeldMessage: boolean, showPin: boolean, showUnreadDot: boolean): StatusRest {
  // A message from another thread waits for the owner's send or discard: it
  // needs the user whatever the thread is doing, so it wins over every glyph.
  if (hasHeldMessage) return 'held';
  if (showPin) return 'pinned';
  if (showUnreadDot) return 'unread';
  return 'status';
}

export interface ThreadStatusRest {
  rest: StatusRest;
  displayStatus: DisplayThreadStatus;
  activity: ThreadActivityView;
}

/**
 * The one decision of what a thread's status shows, for the status pin and the thread rows.
 * `heldApart`: the caller shows a held message with an icon of its own, so the
 * status stays the thread's.
 */
export function useThreadStatusRest(
  thread: Thread,
  { canPin, heldApart = false }: { canPin: boolean; heldApart?: boolean },
): ThreadStatusRest {
  const runnerStatus = useRunnerStatusStore((s) => s.status);
  const displayStatus = getDisplayThreadStatus(thread.status, runnerStatus);
  const activity = useThreadActivity(thread);
  const isBusy = isPinBusy(displayStatus, activity);
  const showPin = canPin && !!thread.pinned && !isBusy;
  const isUnread = useThreadReadStore((s) =>
    isThreadUnread(s.readAt, thread.id, thread.completedAt),
  );
  // A failed thread shows its failure, read or not: the unread dot said only
  // "something new" and the failure showed after the thread was opened.
  const showUnreadDot = isUnread && !isBusy && displayStatus !== 'failed';
  const hasHeldMessage = useThreadHasHeldMessage(thread.id);
  return {
    rest: statusRest(hasHeldMessage && !heldApart, showPin, showUnreadDot),
    displayStatus,
    activity,
  };
}

/** The words for a thread's own status. */
export function threadStatusLabel(t: TFunction, status: DisplayThreadStatus): string {
  if (status === 'runner_offline') {
    return t('thread.status.runnerOffline', { defaultValue: 'Runner offline' });
  }
  if (status === 'setting_up') return t('thread.status.settingUp', 'Setting up');
  return t(`thread.status.${status}`);
}

/** Statuses with nothing to attend to: a thread row shows its time alone. */
const QUIET_STATUSES: ReadonlySet<DisplayThreadStatus> = new Set(['completed', 'idle']);

export interface ThreadRowStatus extends ThreadStatusRest {
  /** The status in words, for the row's hover card and for assistive technology. */
  label: string;
}

interface ThreadRowState {
  status: ThreadRowStatus | null;
  activity: ThreadActivityView;
}

/**
 * The status a thread row shows in place of its time, or null when it has none
 * to show: a thread at rest, or one that ended and was read.
 */
export function useThreadRowStatus(
  thread: Thread,
  { heldApart = false }: { heldApart?: boolean } = {},
): ThreadRowState {
  const { t } = useTranslation();
  const shown = useThreadStatusRest(thread, { canPin: false, heldApart });
  const { rest, displayStatus, activity } = shown;
  const withLabel = (label: string) => ({ status: { ...shown, label }, activity });
  if (rest === 'held') return withLabel(t('threadMessages.heldIndicator'));
  if (rest === 'unread') return withLabel(t('thread.status.unread', 'Unread'));
  if (activity.activity === 'none' && QUIET_STATUSES.has(displayStatus)) {
    return { status: null, activity };
  }
  return withLabel(threadActivityTooltip(t, activity) ?? threadStatusLabel(t, displayStatus));
}
