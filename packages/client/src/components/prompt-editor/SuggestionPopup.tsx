import { fileFilterRanges, hasGlobWildcard } from '@funny/shared/file-filter';
import {
  FolderGit2,
  FolderOpen,
  Zap,
  Code2,
  Box,
  FileType,
  List,
  Variable,
  Sparkles,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { HighlightText } from '@/components/ui/highlight-text';
import { Spinner } from '@/components/ui/spinner';
import { FileExtensionIcon } from '@/lib/file-icons';
import { middleTruncate } from '@/lib/text-truncate';
import { cn } from '@/lib/utils';

import { getSuggestionLoadingLabel } from './suggestion-items';
import type { SuggestionItem, SuggestionMenuType } from './types';

interface SuggestionPopupProps {
  items: SuggestionItem[];
  selectedIndex: number;
  loading?: boolean;
  truncated?: boolean;
  onSelect: (item: SuggestionItem) => void;
  onHover: (index: number) => void;
  rect: (() => DOMRect | null) | null;
  type: SuggestionMenuType;
  /** Current search query for highlighting matches */
  query?: string;
  /** Ref to a container element — the popup will match its width and left edge */
  containerRef?: React.RefObject<HTMLElement | null>;
}

/** Icon for a symbol kind */
function SymbolKindIcon({ kind, className }: { kind?: string; className?: string }) {
  switch (kind) {
    case 'class':
      return <Box className={className} />;
    case 'interface':
    case 'type':
      return <FileType className={className} />;
    case 'enum':
      return <List className={className} />;
    case 'variable':
    case 'property':
      return <Variable className={className} />;
    default: // function, method, module
      return <Code2 className={className} />;
  }
}

function suggestionEmptyMessage(
  type: SuggestionMenuType,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  switch (type) {
    case 'file':
      return t('prompt.noFilesMatch', 'No files match');
    case 'project':
      return t('prompt.noProjectsMatch', 'No projects match');
    case 'symbol':
      return t('prompt.noSymbolsMatch', 'No symbols match');
    case 'workflow':
      return t('prompt.noWorkflowsMatch', 'No workflows match');
    default:
      return t('skills.noSkillsFound', 'No skills found');
  }
}

function suggestionItemTestId(type: SuggestionMenuType, id: string): string {
  switch (type) {
    case 'symbol':
      return `symbol-item-${id}`;
    case 'file':
      return `mention-item-${id}`;
    case 'project':
      return `project-item-${id}`;
    case 'workflow':
      return `workflow-item-${id}`;
    default:
      return `slash-item-${id}`;
  }
}

function suggestionItemLabel(type: SuggestionMenuType, label: string): string {
  switch (type) {
    case 'slash':
      return `/${label}`;
    case 'workflow':
      return `>> ${label}`;
    case 'symbol':
    case 'project':
      return label;
    default:
      return middleTruncate(label);
  }
}

function SuggestionItemIcon({ type, item }: { type: SuggestionMenuType; item: SuggestionItem }) {
  if (type === 'symbol') {
    return (
      <SymbolKindIcon
        kind={item.symbolKind}
        className="icon-sm text-muted-foreground mt-0.5 shrink-0"
      />
    );
  }
  if (type === 'project') {
    return <FolderGit2 className="icon-sm text-muted-foreground mt-0.5 shrink-0" />;
  }
  if (type === 'file') {
    return item.fileType === 'folder' ? (
      <FolderOpen className="icon-base text-muted-foreground mt-0.5 shrink-0" />
    ) : (
      <FileExtensionIcon filePath={item.path ?? item.id} className="icon-base mt-0.5 shrink-0" />
    );
  }
  if (item.type === 'workflow') {
    return <WorkflowIcon className="icon-base text-muted-foreground mt-0.5 shrink-0" />;
  }
  if (item.type === 'skill') {
    return <Sparkles className="icon-base text-muted-foreground mt-0.5 shrink-0" />;
  }
  return <Zap className="icon-base text-muted-foreground mt-0.5 shrink-0" />;
}

/**
 * Places the popup above the container (matching its left edge and width) or,
 * without one, above the caret, through the CSS variables its classes read.
 * Hidden while TipTap has no caret rect. Without a container the width falls
 * back to 20rem (Tailwind `w-80`).
 */
function positionSuggestionPopup(
  popup: HTMLElement,
  rect: (() => DOMRect | null) | null,
  container: HTMLElement | null,
) {
  const caret = rect?.() ?? null;
  const { style } = popup;
  if (!caret) {
    style.visibility = 'hidden';
    return;
  }
  const containerRect = container?.getBoundingClientRect();
  style.visibility = '';
  style.setProperty(
    '--suggestion-popup-left',
    `${containerRect ? containerRect.left : caret.left}px`,
  );
  if (containerRect) style.setProperty('--suggestion-popup-width', `${containerRect.width}px`);
  else style.removeProperty('--suggestion-popup-width');
  // Align the popup's bottom edge to the top of the container (or caret)
  style.setProperty(
    '--suggestion-popup-bottom',
    `${window.innerHeight - (containerRect ? containerRect.top : caret.top) + 4}px`,
  );
}

/**
 * The fixed, portalled box of the suggestion popup. Its place and width come
 * from CSS variables that `positionSuggestionPopup` sets before paint.
 */
function SuggestionPopupFrame({
  ref,
  children,
}: {
  ref: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return createPortal(
    <div
      ref={ref}
      data-suggestion-popup
      className="border-border bg-popover text-popover-foreground fixed bottom-[var(--suggestion-popup-bottom)] left-[var(--suggestion-popup-left)] z-50 max-h-52 w-[var(--suggestion-popup-width,20rem)] overflow-y-auto rounded-md border shadow-md"
    >
      {children}
    </div>,
    document.body,
  );
}

export function SuggestionPopup({
  items,
  selectedIndex,
  loading,
  truncated,
  onSelect,
  onHover,
  rect,
  type,
  query = '',
  containerRef,
}: SuggestionPopupProps) {
  const { t } = useTranslation();
  const popupRef = useRef<HTMLDivElement>(null);

  // The popup is positioned against the caret rect and the owner's container,
  // both measured from the DOM, so it is placed in a layout effect (before
  // paint, no flash) rather than during render. `variant` re-runs it when the
  // loading / empty / list body is swapped.
  const variant = loading && items.length === 0 ? 'loading' : items.length === 0 ? 'empty' : 'list';
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (popup) positionSuggestionPopup(popup, rect, containerRef?.current ?? null);
  }, [rect, containerRef, variant]);

  // Scroll selected into view — use scrollTop manipulation instead of
  // scrollIntoView which can scroll parent containers and cause jumps.
  useEffect(() => {
    const container = popupRef.current;
    if (!container) return;
    const el = container.children.item(selectedIndex);
    if (!(el instanceof HTMLElement)) return;
    const elTop = el.offsetTop;
    const elBottom = elTop + el.offsetHeight;
    if (elTop < container.scrollTop) {
      container.scrollTop = elTop;
    } else if (elBottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = elBottom - container.clientHeight;
    }
  }, [selectedIndex]);

  if (loading && items.length === 0) {
    const loadingLabel = getSuggestionLoadingLabel(type);
    return (
      <SuggestionPopupFrame ref={popupRef}>
        <div className="text-muted-foreground flex items-center gap-2 px-3 py-2 text-xs">
          <Spinner size="xs" />
          {t(loadingLabel.key, loadingLabel.fallback)}
        </div>
      </SuggestionPopupFrame>
    );
  }

  if (items.length === 0) {
    return (
      <SuggestionPopupFrame ref={popupRef}>
        <div className="text-muted-foreground px-3 py-2 text-xs">
          {suggestionEmptyMessage(type, t)}
        </div>
      </SuggestionPopupFrame>
    );
  }

  return (
    <SuggestionPopupFrame ref={popupRef}>
      {items.map((item, i) => (
        <button
          type="button"
          key={`${item.type}:${item.id}`}
          data-testid={suggestionItemTestId(type, item.id)}
          className={cn(
            'flex w-full items-start gap-2 px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent',
            i === selectedIndex && 'bg-accent',
          )}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(item);
          }}
          onMouseEnter={() => onHover(i)}
        >
          <SuggestionItemIcon type={type} item={item} />
          <div className="min-w-0">
            <HighlightText
              text={suggestionItemLabel(type, item.label)}
              query={query}
              ranges={
                type === 'file' && hasGlobWildcard(query)
                  ? fileFilterRanges(suggestionItemLabel(type, item.label), query)
                  : undefined
              }
              className="block truncate font-mono text-xs font-medium"
            />
            {type === 'symbol' && item.path && (
              <span className="text-muted-foreground block truncate text-xs">
                {middleTruncate(item.path, 50)}
                {item.symbolLine ? `:${item.symbolLine}` : ''}
              </span>
            )}
            {item.description && (
              <HighlightText
                text={item.description}
                query={query}
                className="text-muted-foreground block truncate text-xs"
              />
            )}
          </div>
        </button>
      ))}
      {truncated && (
        <div className="border-border text-muted-foreground border-t px-3 py-1.5 text-xs">
          {t('prompt.moreFilesHint', 'Type to narrow results\u2026')}
        </div>
      )}
    </SuggestionPopupFrame>
  );
}
