import { useId } from 'react';
import { useTranslation } from 'react-i18next';

/** A wavy rule that fills its row, whatever its width. */
function Wave() {
  const id = useId();
  return (
    <svg className="h-1.5 min-w-0 flex-1" aria-hidden="true">
      <defs>
        <pattern id={id} width="12" height="6" patternUnits="userSpaceOnUse">
          <path d="M0 3 Q3 0 6 3 T12 3" fill="none" stroke="currentColor" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

/** The line before the first thing written in the thread while the user was not looking at it. */
export function UnseenDivider() {
  const { t } = useTranslation();
  const label = t('thread.unseenDivider', 'New');
  return (
    <div
      role="separator"
      aria-label={label}
      data-testid="thread-unseen-divider"
      className="text-status-info flex items-center gap-3 px-3 py-1 text-xs font-medium"
    >
      <Wave />
      <span className="shrink-0">{label}</span>
      <Wave />
    </div>
  );
}
