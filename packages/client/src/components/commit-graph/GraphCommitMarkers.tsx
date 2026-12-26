import { useTranslation } from 'react-i18next';

import { type GitStat, GitStatChip } from '@/components/git/GitStatChip';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { GIT_UNPULLED_ICON, GIT_UNPUSHED_ICON } from '@/lib/git-icons';
import { gitSyncStateConfig, shortTimeAgo } from '@/lib/thread-utils';

export function GraphCommitTime({ committedAt }: { committedAt: string }) {
  const now = useMinuteTick();

  return <span>{shortTimeAgo(committedAt, now)}</span>;
}

/**
 * One side of a commit's sync state, drawn like a thread's (`GitStatsChip`): an
 * arrow up for not pushed, down for not pulled, in the sidebar's color. The
 * newest commit of a run carries the run's size (the count the sidebar shows);
 * an older commit of the run counts itself, 1.
 */
function GraphCommitSyncStat({
  side,
  count = 1,
  shortHash,
}: {
  side: 'unpushed' | 'unpulled';
  count?: number;
  shortHash: string;
}) {
  const { t } = useTranslation();
  const unpushed = side === 'unpushed';
  return (
    <GitStatChip
      testId={`graph-${side}-${shortHash}`}
      className={gitSyncStateConfig.unpushed.className}
      icon={unpushed ? GIT_UNPUSHED_ICON : GIT_UNPULLED_ICON}
      count={count}
      tooltip={unpushed ? t('history.unpushed', 'Not pushed') : t('history.unpulled', 'Not pulled')}
    />
  );
}

/** A commit's not pushed / not pulled stats, for the chip group they are drawn in. */
export function graphCommitSyncStats({
  unpushed,
  unpulled,
  unpushedCount,
  unpulledCount,
  shortHash,
}: {
  unpushed: boolean;
  unpulled: boolean;
  unpushedCount?: number;
  unpulledCount?: number;
  shortHash: string;
}): GitStat[] {
  return [
    {
      key: 'unpushed',
      node: unpushed && (
        <GraphCommitSyncStat side="unpushed" count={unpushedCount} shortHash={shortHash} />
      ),
    },
    {
      key: 'unpulled',
      node: unpulled && (
        <GraphCommitSyncStat side="unpulled" count={unpulledCount} shortHash={shortHash} />
      ),
    },
  ];
}
