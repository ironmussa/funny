/**
 * The card a branch chip shows on hover: a title, the branch name, its facts as
 * label / value rows, and its actions. One frame for every branch card (the
 * History graph's refs, the factory's lanes), so they look the same; each
 * caller supplies its own rows and actions.
 */
import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

export function BranchDetailCard({
  title,
  branch,
  children,
  actions,
  testId,
}: {
  /** Small uppercase line above the name ("Branch", "Base branch", …). */
  title: string;
  branch: string;
  /** The rows: `BranchDetailRow`s, or `<dt>` / `<dd>` pairs. */
  children?: ReactNode;
  /** Buttons under a separator; nothing is drawn when empty. */
  actions?: ReactNode;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-3 text-xs" data-testid={testId}>
      <div className="min-w-0">
        <div className="text-muted-foreground text-2xs font-medium uppercase">{title}</div>
        <div className="truncate font-mono font-semibold">{branch}</div>
      </div>
      {children && (
        <dl className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 gap-y-1.5">{children}</dl>
      )}
      {actions && (
        <div className="border-border/70 flex border-t pt-3">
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

/** The card's "View branch on GitHub" button. */
export function BranchGithubButton({ href, testId }: { href: string; testId: string }) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      gap="snug"
      render={<a href={href} target="_blank" rel="noopener noreferrer" data-testid={testId} />}
    >
      <ExternalLink className="icon-sm" aria-hidden="true" />
      {t('graph.viewBranchOnGithub', 'View branch on GitHub')}
    </Button>
  );
}
