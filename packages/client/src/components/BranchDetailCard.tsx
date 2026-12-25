/**
 * The card a branch chip shows on hover, laid out like a thread row's tooltip:
 * the branch's state in words, then where it is as the powerline (project /
 * branch), then its facts as label / value rows, and its actions. The branch's
 * GitHub page and a copy button sit beside the powerline. One frame for every
 * branch card (the History graph's refs, the factory's lanes), so they look the
 * same; each caller supplies its own rows and actions.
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

/**
 * The surface every branch card opens in. It grows with the branch's name, so a
 * long one stays on one line, up to a cap that never passes the window.
 */
export function BranchHoverCardContent(
  props: Omit<ComponentProps<typeof HoverCardContent>, 'className'>,
) {
  return <HoverCardContent {...props} className="w-fit max-w-[min(32rem,calc(100vw-2rem))]" />;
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
  /** The branch's state in words, the card's first line. */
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
  const { t } = useTranslation();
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
    <div className="flex flex-col gap-1" data-testid={testId}>
      {status && <div data-testid={`${testId}-status`}>{status}</div>}
      {/* At the end: when the branch takes a line of its own, its buttons sit beside it. */}
      <div className="flex min-w-0 items-end gap-1">
        <PowerlineBar
          segments={segments}
          tooltips={false}
          fullLabels
          data-testid={`${testId}-powerline`}
        />
        {githubUrl && <GitHubExternalLink url={githubUrl} data-testid={`${testId}-github`} />}
        <CopyButton
          value={branch}
          label={t('graph.copyRef', 'Copy {{ref}}', { ref: branch })}
          copiedLabel={t('graph.copiedRef', 'Copied {{ref}}', { ref: branch })}
          size="icon-3xs"
          className="shrink-0"
          data-testid={`${testId}-copy`}
        />
      </div>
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
