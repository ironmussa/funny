/**
 * The card a branch chip or a thread row shows on hover: a state in words, then
 * where it is as the powerline (project / branch), then its facts as label /
 * value rows, and its actions. The branch's GitHub page and a copy button sit
 * beside the powerline. One frame (`BranchCardFrame`) for every such card (the
 * History graph's refs, the factory's lanes, the sidebar's threads), so they
 * look the same; each caller supplies its own rows and actions.
 */
import { Folder, GitBranch, type LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { CopyButton } from '@/components/ui/copy-button';
import { HoverCardContent } from '@/components/ui/hover-card';
import { PowerlineBar, type PowerlineSegmentData } from '@/components/ui/powerline-bar';
import { colorFromName } from '@/components/ui/project-chip';
import { useProjectById } from '@/data/projects/hooks';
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
  icon = GitBranch,
  status,
  githubUrl,
  children,
  actions,
  testId,
}: {
  branch: string;
  /** The branch's project, named before it; without it, the branch alone. */
  projectId?: string | null;
  /** What the ref is: a branch by default, a worktree's branch or a tag. */
  icon?: LucideIcon;
  /** What the card is about right now, in words (a lane's state): its first line. */
  status?: string | null;
  /** The branch's page on GitHub; without it, no arrow beside the name. */
  githubUrl: string | null;
  /** The rows: `BranchDetailRow`s, or `<dt>` / `<dd>` pairs. */
  children?: ReactNode;
  /** Buttons under the rest; nothing is drawn when empty. */
  actions?: ReactNode;
  /** The card's test id; the link and copy buttons add `-github` and `-copy`. */
  testId: string;
}) {
  const project = useProjectById(projectId);
  const segments: PowerlineSegmentData[] = [{ key: 'branch', icon, label: branch }];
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
    <BranchCardFrame
      branch={branch}
      status={status}
      githubUrl={githubUrl}
      actions={actions}
      testId={testId}
      renderPowerline={(buttons) => (
        <PowerlineBar
          segments={segments}
          tooltips={false}
          fullLabels
          trailing={buttons}
          data-testid={`${testId}-powerline`}
        />
      )}
    >
      {children}
    </BranchCardFrame>
  );
}

/** The layout of the card, for a caller that draws its own powerline (a thread row). */
export function BranchCardFrame({
  branch,
  renderPowerline,
  status,
  githubUrl,
  children,
  actions,
  testId,
}: {
  /** What the copy button copies; no button without it. */
  branch?: string;
  /** Where it is: project / branch, with the branch's buttons as its `trailing`. */
  renderPowerline?: (buttons: ReactNode) => ReactNode;
  status?: string | null;
  githubUrl?: string | null;
  children?: ReactNode;
  actions?: ReactNode;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      {status && <div data-testid={`${testId}-status`}>{status}</div>}
      {renderPowerline?.(
        <>
          {githubUrl && <GitHubExternalLink url={githubUrl} data-testid={`${testId}-github`} />}
          {branch && (
            <CopyButton
              value={branch}
              label={t('graph.copyRef', 'Copy {{ref}}', { ref: branch })}
              copiedLabel={t('graph.copiedRef', 'Copied {{ref}}', { ref: branch })}
              size="icon-3xs"
              className="shrink-0"
              data-testid={`${testId}-copy`}
            />
          )}
        </>,
      )}
      {children && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">{children}</dl>
      )}
      {actions && <div className="flex flex-wrap gap-2 py-0.5">{actions}</div>}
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

interface PlacedRowProps {
  /** Said after the value when it is not the card's own (the project folder's). */
  place?: string;
  testId?: string;
}

const placeSuffix = (place?: string) => (place ? ` · ${place}` : '');

/** How the branch compares with its copy on origin. */
export function BranchStateRow({ sync, place, testId }: PlacedRowProps & { sync: BranchSync }) {
  const { t } = useTranslation();
  return (
    <BranchDetailRow label={t('threadCard.branch')}>
      <span data-testid={testId}>
        {branchStateLabel(t, sync)}
        {placeSuffix(place)}
      </span>
    </BranchDetailRow>
  );
}

/** The uncommitted files and lines. */
export function BranchChangesRow({
  files,
  linesAdded,
  linesDeleted,
  place,
  testId,
}: PlacedRowProps & { files: number; linesAdded: number; linesDeleted: number }) {
  const { t } = useTranslation();
  return (
    <BranchDetailRow label={t('threadCard.changes')}>
      <span data-testid={testId}>
        {t('threadCard.files', { count: files })}
        <span className="font-mono whitespace-nowrap">
          {' · '}
          <span className="text-diff-added">+{linesAdded}</span>{' '}
          <span className="text-diff-removed">-{linesDeleted}</span>
        </span>
        {placeSuffix(place)}
      </span>
    </BranchDetailRow>
  );
}

/** When it last changed: a thread's last activity, a branch's last commit. */
export function UpdatedRow({ at, testId }: { at: number; testId?: string }) {
  const { t, i18n } = useTranslation();
  if (!at) return null;
  const date = new Date(at);
  return (
    <BranchDetailRow label={t('threadCard.updated')}>
      <time dateTime={date.toISOString()} data-testid={testId}>
        {date.toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })}
      </time>
    </BranchDetailRow>
  );
}
