import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

interface ProjectMoreThreadsProps {
  /** The project's id, the last part of every test id. */
  id: string;
  /** Whose threads, for assistive technology: a list has one of these rows per project. */
  projectName: string;
  /** How many threads a project shows until "N more" is clicked. */
  limit: number;
  /** How many of its threads the list shows. */
  shown: number;
  /** How many it could show. */
  total: number;
  /** The project has threads that are not loaded: `total` is not all of them. */
  partial: boolean;
  onShowMore: () => void;
  onShowLess: () => void;
  /** Open the thread search on the project. */
  onSearchAll: () => void;
}

/**
 * The line under a project's threads in Activity: "12 more" shows the next ones
 * in place; once open, or when some are not loaded, "Search all" reaches the
 * rest. Nothing when the list already shows every thread.
 */
export function ProjectMoreThreads({
  id,
  projectName,
  limit,
  shown,
  total,
  partial,
  onShowMore,
  onShowLess,
  onSearchAll,
}: ProjectMoreThreadsProps) {
  const { t } = useTranslation();
  const left = total - shown;
  const expanded = shown > limit;
  if (left <= 0 && !expanded && !partial) return null;

  const actions: Array<{ key: string; label: string; onClick: () => void }> = [];
  if (left > 0) {
    const label = partial
      ? t('sidebar.moreThreadsAtLeast', { count: left })
      : t('sidebar.moreThreads', { count: left });
    actions.push({ key: 'more', label, onClick: onShowMore });
  }
  if (expanded) actions.push({ key: 'less', label: t('common.showLess'), onClick: onShowLess });
  if (expanded || left <= 0) {
    actions.push({ key: 'search', label: t('sidebar.searchAllThreads'), onClick: onSearchAll });
  }

  return (
    <div className="text-muted-foreground flex items-center px-0.5 text-xs">
      {actions.map(({ key, label, onClick }, index) => (
        <MoreAction
          key={key}
          separated={index > 0}
          label={`${label} · ${projectName}`}
          testId={`sidebar-project-${key}-${id}`}
          onClick={onClick}
        >
          {label}
        </MoreAction>
      ))}
    </div>
  );
}

function MoreAction(props: {
  separated: boolean;
  label: string;
  testId: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <>
      {props.separated && <span aria-hidden="true">·</span>}
      <button
        type="button"
        onClick={props.onClick}
        aria-label={props.label}
        data-testid={props.testId}
        className="hover:text-foreground cursor-pointer rounded-md px-1.5 py-1 whitespace-nowrap tabular-nums"
      >
        {props.children}
      </button>
    </>
  );
}
