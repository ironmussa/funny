import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

interface Props {
  /** Shows the Back button. */
  onBack?: () => void;
  backTestId?: string;
  /** The screen's name, on one line. */
  title?: ReactNode;
  /** What takes the title's place: a search field, a breadcrumb. */
  children?: ReactNode;
  /** Buttons at the right end, each a `Button` of size `icon-touch`. */
  actions?: ReactNode;
}

/**
 * The bar at the top of every phone screen: at least 56px, with 44px
 * buttons, whatever the font size setting. The side
 * padding is small because a button's box is larger than its icon, so the icon
 * lines up with the 16px margin of the content below.
 */
export function MobileHeader({
  onBack,
  backTestId = 'mobile-header-back',
  title,
  children,
  actions,
}: Props) {
  const { t } = useTranslation();
  return (
    <header
      className="border-border flex h-[max(3.5rem,56px)] shrink-0 items-center border-b px-1"
      data-testid="mobile-header"
    >
      {onBack && (
        <Button
          variant="ghost"
          size="icon-touch"
          onClick={onBack}
          aria-label={t('common.back', 'Back')}
          data-testid={backTestId}
        >
          <ArrowLeft />
        </Button>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-2 px-1 first:pl-3 last:pr-3">
        {title != null && (
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h1>
        )}
        {children}
      </div>
      {actions}
    </header>
  );
}
