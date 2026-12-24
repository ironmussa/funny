/**
 * The card a branch chip shows on hover, laid out like the app's tooltips: the
 * branch name as its title, its facts as label / value rows, and its actions. The
 * branch's GitHub page and a copy button sit beside the name. One frame for every branch card (the
 * History graph's refs, the factory's lanes), so they look the same; each
 * caller supplies its own rows and actions.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { CopyButton } from '@/components/ui/copy-button';

export function BranchDetailCard({
  branch,
  githubUrl,
  children,
  actions,
  testId,
}: {
  branch: string;
  /** The branch's page on GitHub; without it, no arrow beside the name. */
  githubUrl: string | null;
  /** The rows: `BranchDetailRow`s, or `<dt>` / `<dd>` pairs. */
  children?: ReactNode;
  /** Buttons under a separator; nothing is drawn when empty. */
  actions?: ReactNode;
  /** The card's test id; the link and copy buttons add `-github` and `-copy`. */
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <div className="flex min-w-0 items-center gap-1">
        <span className="truncate font-mono font-medium">{branch}</span>
        {githubUrl && <GitHubExternalLink url={githubUrl} data-testid={`${testId}-github`} />}
        <CopyButton
          value={branch}
          label={t('graph.copyRef', 'Copy {{ref}}', { ref: branch })}
          copiedLabel={t('graph.copiedRef', 'Copied {{ref}}', { ref: branch })}
          className="size-4 shrink-0"
          data-testid={`${testId}-copy`}
        />
      </div>
      {children && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">{children}</dl>
      )}
      {actions && (
        <div className="border-border/70 flex border-t py-1.5">
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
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
