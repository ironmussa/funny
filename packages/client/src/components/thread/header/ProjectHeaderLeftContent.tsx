import {
  editableThreadTitle,
  renamedThreadTitle,
  threadDisplayTitle,
} from '@funny/shared/thread-title';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  openThreadInNewGridColumn,
  showThreadInGrid,
} from '@/components/live-columns/grid-thread-opener';
import { ThreadToolPolicyBadge } from '@/components/thread/header/ThreadToolPolicyBadge';
import { ThreadTitle } from '@/components/thread/ThreadTitle';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useProjectById } from '@/data/projects/hooks';
import { useResettableState } from '@/hooks/use-resettable-state';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { scopedViewPath } from '@/lib/project-scope';
import { useThreadById } from '@/lib/thread-selectors';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadId, useThreadProjectId, useThreadSelector } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

/**
 * The thread that spawned this one (`parentThreadId`): its title, so the child
 * says who its parent is, and a click opens it: in a new column while the grid
 * is shown (or its own column when it has one), so the child stays in view.
 */
export function ParentThreadLink({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const parent = useThreadById(threadId);
  const label = threadDisplayTitle(parent?.title, t('thread.parentThread', 'Parent thread'));
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          data-testid="header-back-parent"
          variant="muted"
          size="sm"
          onClick={() => {
            if (openThreadInNewGridColumn(threadId)) return;
            if (parent) navigate(buildPath(getThreadRoute(parent)));
            else showThreadInGrid(threadId, navigate);
          }}
          className="max-w-[200px] min-w-0 shrink"
        >
          <ArrowLeft className="icon-base shrink-0" />
          <span className="min-w-0" data-testid="header-parent-title">
            <ThreadTitle
              thread={{ title: parent?.title }}
              variant="inline"
              fallback={t('thread.parentThread', 'Parent thread')}
            />
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {t('thread.backToParentNamed', {
          title: label,
          defaultValue: 'Spawned from “{{title}}”: open the parent thread',
        })}
      </TooltipContent>
    </Tooltip>
  );
}

interface ProjectHeaderLeftContentProps {
  leading?: ReactNode;
}

export function ProjectHeaderLeftContent({ leading }: ProjectHeaderLeftContentProps) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const activeThreadId = useThreadId();
  const activeThreadProjectId = useThreadProjectId();
  const activeThreadTitle = useThreadSelector((t) => t?.title);
  const activeThreadParentId = useThreadSelector((t) => t?.parentThreadId);
  const activeThreadToolPolicy = useThreadSelector((t) => t?.toolPolicy);
  const renameThread = useThreadStore((s) => s.renameThread);
  const closeRightPanel = useUIStore((s) => s.closeRightPanel);
  const kanbanContext = useUIStore((s) => s.kanbanContext);
  const [isEditingTitle, setIsEditingTitle] = useResettableState(false, [activeThreadId]);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  const startEditingTitle = useCallback(() => {
    if (!activeThreadId) return;
    setTitleDraft(editableThreadTitle(activeThreadTitle ?? ''));
    setIsEditingTitle(true);
  }, [activeThreadId, activeThreadTitle, setIsEditingTitle]);

  const commitTitleEdit = useCallback(() => {
    if (!activeThreadId || !activeThreadProjectId) {
      setIsEditingTitle(false);
      return;
    }
    const next = renamedThreadTitle(activeThreadTitle ?? '', titleDraft);
    if (next) {
      renameThread(activeThreadId, activeThreadProjectId, next);
      toast.success(t('toast.threadRenamed', { title: threadDisplayTitle(next) }));
    }
    setIsEditingTitle(false);
  }, [
    activeThreadId,
    activeThreadProjectId,
    activeThreadTitle,
    renameThread,
    setIsEditingTitle,
    t,
    titleDraft,
  ]);

  const cancelTitleEdit = useCallback(() => {
    setIsEditingTitle(false);
  }, [setIsEditingTitle]);

  useEffect(() => {
    if (isEditingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [isEditingTitle]);

  const handleBackToKanban = useCallback(() => {
    if (!kanbanContext) return;

    const basePath = kanbanContext.viewMode === 'list' ? '/list' : '/kanban';

    // Close the review pane when returning to the board/list
    closeRightPanel();

    // Navigate back to the originating view (list or kanban).
    // kanbanContext is cleared by useRouteSync when it detects the route,
    // ensuring both allThreadsProjectId and kanbanContext update in the same render.
    // The list's own query keeps every filter the user had set.
    const params = new URLSearchParams(kanbanContext.listQuery ?? '');
    params.delete('highlight');
    params.delete('returnThread');
    params.delete('project');
    if (kanbanContext.search) params.set('search', kanbanContext.search);
    if (kanbanContext.caseSensitive) params.set('cs', '1');
    if (kanbanContext.threadId) params.set('highlight', kanbanContext.threadId);
    const qs = params.toString();
    const view = qs ? `${basePath}?${qs}` : basePath;
    // The projects picked now, which may have changed since the thread was opened.
    navigate(buildPath(scopedViewPath(view, useSidebarProjectStore.getState().projectIds)));
  }, [kanbanContext, navigate, closeRightPanel]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {leading}
      {kanbanContext && activeThreadId && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              data-testid="header-back-kanban"
              variant="muted"
              size="icon-sm"
              onClick={handleBackToKanban}
              className="shrink-0"
            >
              <ArrowLeft className="icon-base" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {kanbanContext.viewMode === 'list'
              ? t('allThreads.backToList', 'Back to list')
              : t('kanban.backToBoard', 'Back to Kanban')}
          </TooltipContent>
        </Tooltip>
      )}
      {!kanbanContext && activeThreadParentId && (
        <ParentThreadLink threadId={activeThreadParentId} />
      )}
      <Breadcrumb className="min-w-0">
        <BreadcrumbList>
          <ThreadProjectBreadcrumb />
          {activeThreadId && (
            <BreadcrumbItem className="max-w-[240px] min-w-0 sm:max-w-[360px] md:max-w-[520px]">
              {isEditingTitle ? (
                <span className="inline-grid max-w-full min-w-0 justify-start justify-items-start">
                  <span
                    aria-hidden
                    className="invisible col-start-1 row-start-1 overflow-hidden text-left text-sm font-medium whitespace-pre"
                  >
                    {titleDraft || ' '}
                  </span>
                  <Input
                    aria-label="Thread title"
                    variant="bare-strong"
                    weight="medium"
                    ref={titleInputRef}
                    data-testid="header-thread-title-input"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={commitTitleEdit}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitTitleEdit();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelTitleEdit();
                      }
                    }}
                    className="col-start-1 row-start-1 h-auto min-w-0 text-left"
                  />
                </span>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      data-testid="header-thread-title"
                      onClick={startEditingTitle}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          startEditingTitle();
                        }
                      }}
                      className="hover:text-accent-foreground block max-w-full min-w-0 cursor-text text-sm font-medium"
                    >
                      <ThreadTitle
                        thread={{ title: activeThreadTitle, projectId: activeThreadProjectId }}
                        variant="header"
                      />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    className="max-w-[min(32rem,calc(100vw-2rem))]"
                    data-testid="header-thread-title-tooltip"
                  >
                    {/* Whole: the header cuts a long title. */}
                    <p className="text-sm wrap-anywhere">{threadDisplayTitle(activeThreadTitle)}</p>
                    <p className="mt-1 opacity-70">{t('thread.renameTitle', 'Click to rename')}</p>
                  </TooltipContent>
                </Tooltip>
              )}
            </BreadcrumbItem>
          )}
          {activeThreadId && activeThreadToolPolicy && (
            <BreadcrumbItem className="shrink-0">
              <ThreadToolPolicyBadge policy={activeThreadToolPolicy} />
            </BreadcrumbItem>
          )}
        </BreadcrumbList>
      </Breadcrumb>
    </div>
  );
}

function ThreadProjectBreadcrumb() {
  const activeThreadId = useThreadId();
  const activeThreadProjectId = useThreadProjectId();
  const projectName = useProjectById(activeThreadProjectId)?.name;
  return (
    <>
      {activeThreadId && projectName && (
        <>
          {/* The project name is always shown whole: the thread title gives way instead. */}
          <BreadcrumbItem className="shrink-0" data-testid="header-project-name">
            <span className="whitespace-nowrap">{projectName}</span>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="shrink-0">/</BreadcrumbSeparator>
        </>
      )}
    </>
  );
}
