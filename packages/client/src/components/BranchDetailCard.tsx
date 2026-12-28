/**
 * The cards a branch opens on hover, on one surface (`BranchHoverCardContent`).
 * - `BranchLine`: the branch's chip and its facts on one line, for the History
 *   graph's refs and the sidebar's threads.
 * - `BranchDetailCard`: a state in words, the powerline (project / branch) and
 *   label / value rows, for the factory's lanes, whose facts need their names.
 */
import { Folder, GitBranch } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { DiffStats } from '@/components/DiffStats';
import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { CopyButton } from '@/components/ui/copy-button';
import { HoverCardContent } from '@/components/ui/hover-card';
import { PowerlineBar, type PowerlineSegmentData } from '@/components/ui/powerline-bar';
import { colorFromName } from '@/components/ui/project-chip';
import { WithTooltip } from '@/components/ui/tooltip';
import { useProjectById } from '@/data/projects/hooks';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { branchStateLabel, type BranchSync } from '@/lib/branch-state';

/** A branch card grows with the branch's name, so a long one stays on one line, up to a cap. */
export const BRANCH_CARD_WIDTH = 'w-fit max-w-[min(32rem,calc(100vw-2rem))]';

/** The surface every branch card opens in; it never passes the window. */
export function BranchHoverCardContent(
  props: Omit<ComponentProps<typeof HoverCardContent>, 'className'>,
) {
  return <HoverCardContent {...props} className={BRANCH_CARD_WIDTH} />;
}

export function BranchDetailCard({
  branch,
  projectId,
  status,
  githubUrl,
  children,
  testId,
}: {
  branch: string;
  /** The branch's project, named before it; without it, the branch alone. */
  projectId?: string | null;
  /** What the card is about right now, in words (a lane's state): its first line. */
  status?: string | null;
  /** The branch's page on GitHub; without it, no arrow beside the name. */
  githubUrl: string | null;
  /** The rows: `BranchDetailRow`s, or `<dt>` / `<dd>` pairs. */
  children?: ReactNode;
  /** The card's test id; the link and copy buttons add `-github` and `-copy`. */
  testId: string;
}) {
  const { t } = useTranslation();
  const project = useProjectById(projectId);
  const segments: PowerlineSegmentData[] = [{ key: 'branch', icon: GitBranch, label: branch }];
  if (project) {
    segments.unshift({
      key: 'project',
      icon: Folder,
      label: project.name,
      iconColor: project.color || colorFromName(project.name),
      keepLabel: true,
    });
  }
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      {status && <div data-testid={`${testId}-status`}>{status}</div>}
      <PowerlineBar
        segments={segments}
        tooltips={false}
        fullLabels
        trailing={
          <>
            {githubUrl && <GitHubExternalLink url={githubUrl} data-testid={`${testId}-github`} />}
            <CopyButton
              value={branch}
              label={t('graph.copyRef', 'Copy {{ref}}', { ref: branch })}
              copiedLabel={t('graph.copiedRef', 'Copied {{ref}}', { ref: branch })}
              size="icon-3xs"
              className="shrink-0"
              data-testid={`${testId}-copy`}
            />
          </>
        }
        data-testid={`${testId}-powerline`}
      />
      {children && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">{children}</dl>
      )}
    </div>
  );
}

/** One label / value row of a branch card. */
export function BranchDetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

type BranchChipProps = Pick<
  ComponentProps<typeof BranchBadge>,
  'branch' | 'inWorktree' | 'isTag' | 'color'
>;

/** The branch's chip; a click copies its name, which the tooltip says in full. */
function CopyableBranch({ testId, ...chip }: BranchChipProps & { testId: string }) {
  const { t } = useTranslation();
  const [, copy] = useCopyToClipboard();
  const label = t('graph.copyRef', 'Copy {{ref}}', { ref: chip.branch });
  return (
    <WithTooltip label={label}>
      <button
        type="button"
        aria-label={label}
        className="focus-ring-outset inline-flex min-w-0 cursor-pointer rounded-full hover:brightness-90"
        onClick={() => void copy(chip.branch)}
        data-testid={`${testId}-copy`}
      >
        <BranchBadge {...chip} size="xs" tooltip={false} data-testid={`${testId}-branch`} />
      </button>
    </WithTooltip>
  );
}

/**
 * A branch and its facts on one line: its chip, its page on GitHub, then the
 * facts (`BranchChanges`, `BranchState`, `UpdatedTime`), each with its label
 * for screen readers only. Only a branch too long for the line is cut.
 */
export function BranchLine({
  chip,
  githubUrl,
  children,
  action,
  testId,
}: {
  /** The branch; without it (a scratch thread), its facts alone. */
  chip?: BranchChipProps;
  /** The branch's page on GitHub; without it, no arrow beside the chip. */
  githubUrl?: string | null;
  /** The facts, as `<dt>` / `<dd>` pairs. */
  children: ReactNode;
  /** A button under the line (push, pull). */
  action?: ReactNode;
  /** The test id; the chip adds `-copy` and `-branch`, the link `-github`. */
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        {chip && <CopyableBranch {...chip} testId={testId} />}
        {githubUrl && <GitHubExternalLink url={githubUrl} data-testid={`${testId}-github`} />}
        <dl className="flex shrink-0 items-center gap-1.5">{children}</dl>
      </div>
      {action && <div className="flex">{action}</div>}
    </div>
  );
}

/** How the branch compares with its copy on origin, in words. */
export function BranchState({ sync, testId }: { sync: BranchSync; testId?: string }) {
  const { t } = useTranslation();
  return (
    <>
      <dt className="sr-only">{t('threadCard.branch')}</dt>
      <dd className="text-muted-foreground" data-testid={testId}>
        {branchStateLabel(t, sync)}
      </dd>
    </>
  );
}

/**
 * The uncommitted files and lines, as the chip every other place shows them
 * with. The chip says what it is: its label is only for screen readers.
 */
export function BranchChanges({
  files,
  linesAdded,
  linesDeleted,
  trailing,
  testId,
}: {
  files: number;
  linesAdded: number;
  linesDeleted: number;
  /** More chips on the same line. */
  trailing?: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <dt className="sr-only">{t('threadCard.changes')}</dt>
      <dd className="flex items-center gap-1.5" data-testid={testId}>
        <DiffStats dirtyFileCount={files} linesAdded={linesAdded} linesDeleted={linesDeleted} />
        {trailing}
      </dd>
    </>
  );
}

/**
 * How long ago it last changed (a thread's last activity, a branch's last
 * commit), as short as on a thread's row. The time alone: what it is and the
 * exact date are its tooltip.
 */
export function UpdatedTime({ at, testId }: { at: number; testId?: string }) {
  const { t, i18n } = useTranslation();
  const ago = useTimeAgo(at || undefined);
  if (!at) return null;
  const date = new Date(at);
  const label = t('threadCard.updated');
  const exact = date.toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <>
      <dt className="sr-only">{label}</dt>
      <dd>
        <WithTooltip label={`${label} ${exact}`}>
          <time dateTime={date.toISOString()} data-testid={testId}>
            {ago}
          </time>
        </WithTooltip>
      </dd>
    </>
  );
}
