import { useTranslation } from 'react-i18next';

interface ViewAllButtonProps {
  onClick: () => void;
  /** Whose threads, for assistive technology: a list may have several of these buttons. */
  projectName: string;
  'data-testid'?: string;
}

export function ViewAllButton({ onClick, projectName, ...props }: ViewAllButtonProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${t('sidebar.viewAll')} · ${projectName}`}
      className="text-muted-foreground/60 hover:text-foreground flex w-full cursor-pointer items-center rounded-md bg-transparent py-1.5 pl-2 text-left text-sm transition-colors"
      {...props}
    >
      {t('sidebar.viewAll')}
    </button>
  );
}
