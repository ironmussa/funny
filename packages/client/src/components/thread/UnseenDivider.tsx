import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { ConversationDivider } from './ConversationDivider';

// Plain ASCII only: another character can take a different width in the user's code font.
const RABBIT = ['(\\_/)', '(o.o)', '/ > >'].join('\n');
const BUSH = ['  .oOo.', '.oO@@@Oo.'].join('\n');

const ART = 'font-mono leading-none whitespace-pre select-none';
/** A bush gives way in a narrow column, so the rabbit and the label always fit. */
const BUSH_ART = cn(
  ART,
  // A muted green that reads on light and dark themes alike.
  'min-w-0 overflow-hidden text-[color-mix(in_srgb,var(--color-status-success)_50%,var(--color-muted-foreground))]',
);

/** The line before the first thing written in the thread while the user was not looking at it. */
export function UnseenDivider() {
  const { t } = useTranslation();
  const label = t('thread.unseenDivider', 'New');
  return (
    <ConversationDivider
      aria-label={label}
      className="cursor-default items-end gap-2"
      data-testid="thread-unseen-divider"
    >
      <span className={BUSH_ART} aria-hidden>
        {BUSH}
      </span>
      <span className={cn(ART, 'text-foreground shrink-0')} aria-hidden>
        {RABBIT}
      </span>
      <span className="text-status-info shrink-0 leading-none">{label}</span>
      <span className={BUSH_ART} aria-hidden>
        {BUSH}
      </span>
    </ConversationDivider>
  );
}
