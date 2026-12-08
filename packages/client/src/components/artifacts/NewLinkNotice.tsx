import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';

/** A link that was just made: its path is available this once. */
export interface NewLink {
  /** The artifact's title. */
  title: string;
  /** `/f/<token>`, relative to this origin. */
  path: string;
}

/**
 * Shows a new link's address, the only time it exists outside the respondent's
 * hands: the server keeps a hash of the token, so a dismissed link cannot be
 * shown again.
 */
export function NewLinkNotice({ link, onDismiss }: { link: NewLink; onDismiss: () => void }) {
  const { t } = useTranslation();
  const url = `${window.location.origin}${link.path}`;
  return (
    <div
      className="border-border bg-accent/40 flex items-center gap-3 border-b px-4 py-2 text-sm"
      data-testid="artifact-new-link"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span>
          {t(
            'artifacts.newLinkNotice',
            'Link for "{{title}}". Copy it now: it is not shown again.',
            { title: link.title },
          )}
        </span>
        <span
          className="text-muted-foreground truncate font-mono text-xs"
          data-testid="artifact-new-link-url"
        >
          {url}
        </span>
      </div>
      <CopyButton
        value={url}
        label={t('artifacts.copyLink', 'Copy link')}
        data-testid="artifact-new-link-copy"
      />
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={onDismiss}
        aria-label={t('common.close', 'Close')}
        data-testid="artifact-new-link-dismiss"
      >
        <X />
      </Button>
    </div>
  );
}
