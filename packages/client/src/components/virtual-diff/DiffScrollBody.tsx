import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';
import type { MouseEvent as ReactMouseEvent, ReactNode, Ref } from 'react';

import type { RenderRow } from '@/lib/diff/types';
import { cn } from '@/lib/utils';

import { DiffRowContent } from './DiffRowContent';
import type { DiffRowContentProps } from './DiffRowContent';
import { StickyHunkHeader } from './StickyHunkHeader';

interface DiffScrollBodyProps {
  showMinimap: boolean;
  className: string | undefined;
  testId: string | undefined;
  scrollAreaId: string;
  scrollCallbackRef: (node: HTMLDivElement | null) => void;
  hScrollBarRef: Ref<HTMLDivElement>;
  hSpacerWidth: number;
  needsHScroll: boolean;
  drag: {
    handleDragMouseDown: (e: ReactMouseEvent) => void;
    handleDragMouseMove: (e: ReactMouseEvent) => void;
    handleDragMouseUp: () => void;
  };
  stickyHunk: { text: string; hunkStartIdx?: number } | null;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  renderRows: RenderRow[];
  rowHeightMap: Map<number, number> | null;
  totalSize: number;
  /**
   * Unified mode without wrapping: the diff's longest line. Laid out as an
   * invisible sizer, it gives the rows container its width.
   */
  sizerText: string | undefined;
  /** Search matches before each render row (prefix sums), when searching. */
  matchOffsets: number[] | undefined;
  /** Props shared by every row's content. */
  rowContent: Omit<DiffRowContentProps, 'row' | 'matchOffset'>;
}

type DragHandlers = DiffScrollBodyProps['drag'];

/** Swallow clicks on the gutter so the checkboxes only react to drag-select. */
function swallowGutterClick(e: ReactMouseEvent) {
  if (e.target instanceof Element && e.target.closest('[data-gutter]')) {
    e.stopPropagation();
    e.preventDefault();
  }
}

/** Pointer handlers of the scroll area: drag-select, only when lines are selectable. */
function scrollAreaHandlers(selectable: boolean, drag: DragHandlers) {
  if (!selectable) {
    return {
      onMouseDown: undefined,
      onMouseMove: undefined,
      onMouseUp: undefined,
      onClickCapture: undefined,
    };
  }
  return {
    onMouseDown: drag.handleDragMouseDown,
    onMouseMove: drag.handleDragMouseMove,
    onMouseUp: drag.handleDragMouseUp,
    onClickCapture: swallowGutterClick,
  };
}

/**
 * The line that sizes the rows container in unified mode. The rows are
 * absolutely positioned, so they give the container no width of their own: this
 * in-flow copy of the longest line does, in the rows' font and with their
 * gutter, so every row (and its +/- background) is as wide as the longest text.
 * The browser measures it, so the width follows the font actually rendered. An
 * estimated width fell short of the text whenever the measuring font differed,
 * and the row backgrounds ended before the end of the horizontal scroll.
 */
function DiffWidthSizer({ text, selectable }: { text: string; selectable: boolean }) {
  return (
    <div
      aria-hidden
      data-testid="diff-width-sizer"
      className={cn(
        'invisible h-0 w-max overflow-hidden pr-4 font-mono text-(length:--diff-font-size) whitespace-pre',
        // The row's gutter: two line-number columns (2 × w-11) and the +/- column
        // (w-4), plus the checkbox column (pl-1 + w-5) when lines are selectable.
        selectable ? 'pl-32' : 'pl-26',
      )}
    >
      {text}
    </div>
  );
}

/**
 * One absolutely positioned virtual row; measured by the virtualizer when wrapping.
 *
 * Positioned with `top`, not `translateY`: at a fractional device pixel ratio
 * (Windows 125% / 150%) a row height such as 23px lands every other row on half
 * a device pixel. A translated box is painted with antialiased edges there, so
 * the card shows through between two tinted (+/-) rows as a dark line. Layout
 * positions are snapped to device pixels, so adjacent rows abut exactly.
 */
function VirtualRowSlot({
  vItem,
  rowH,
  wordWrap,
  measureElement,
  children,
}: {
  vItem: VirtualItem;
  rowH: number;
  wordWrap: boolean;
  measureElement: (node: Element | null) => void;
  children: ReactNode;
}) {
  return (
    <div
      {...(wordWrap ? { ref: measureElement, 'data-index': vItem.index } : {})}
      data-testid="diff-virtual-row"
      className={cn(
        'absolute top-[var(--vdiff-item-top)] left-0 w-full',
        wordWrap ? 'min-h-[var(--vdiff-item-height)]' : 'h-[var(--vdiff-item-height)]',
      )}
      style={{
        '--vdiff-item-top': `${vItem.start}px`,
        '--vdiff-item-height': `${rowH}px`,
      }}
    >
      {children}
    </div>
  );
}

/** The virtualized rows container: only the rows in view are mounted. */
function DiffVirtualRows({
  virtualizer,
  renderRows,
  rowHeightMap,
  totalSize,
  sizerText,
  matchOffsets,
  rowContent,
}: Pick<
  DiffScrollBodyProps,
  | 'virtualizer'
  | 'renderRows'
  | 'rowHeightMap'
  | 'totalSize'
  | 'sizerText'
  | 'matchOffsets'
  | 'rowContent'
>) {
  // In split/three-pane mode, horizontal scroll is handled via CSS translateX on
  // each pane's text: the container stays at 100% so flex-1 columns divide the
  // *visible* width equally. Only unified mode grows it, to its sizer line.
  return (
    <div
      className={cn(
        'relative h-[var(--vdiff-total-size)] min-w-full',
        sizerText ? 'w-max' : 'w-full',
      )}
      style={{ '--vdiff-total-size': `${totalSize}px` }}
    >
      {sizerText && <DiffWidthSizer text={sizerText} selectable={rowContent.selectable} />}
      {virtualizer.getVirtualItems().map((vItem) => (
        <VirtualRowSlot
          key={vItem.index}
          vItem={vItem}
          rowH={rowHeightMap?.get(vItem.index) ?? rowContent.rowHeight}
          wordWrap={rowContent.wordWrap}
          measureElement={virtualizer.measureElement}
        >
          <DiffRowContent
            {...rowContent}
            row={renderRows[vItem.index]}
            matchOffset={matchOffsets?.[vItem.index]}
          />
        </VirtualRowSlot>
      ))}
    </div>
  );
}

/** Single horizontal scrollbar for split/three-pane mode. */
function DiffHScrollbar({
  hScrollBarRef,
  hSpacerWidth,
}: {
  hScrollBarRef: Ref<HTMLDivElement>;
  hSpacerWidth: number;
}) {
  return (
    <div
      ref={hScrollBarRef}
      className="scroll-fade-none scrollbar-visible h-2.5 shrink-0 overflow-x-auto overflow-y-hidden"
      data-testid="diff-h-scrollbar"
    >
      <div
        className="h-px w-[var(--vdiff-h-spacer-width)]"
        style={{ '--vdiff-h-spacer-width': `${hSpacerWidth}px` }}
      />
    </div>
  );
}

/** The vertical scroll area: sticky hunk header over the virtualized rows. */
function DiffScrollArea({
  scrollAreaId,
  scrollCallbackRef,
  needsHScroll,
  drag,
  stickyHunk,
  virtualizer,
  renderRows,
  rowHeightMap,
  totalSize,
  sizerText,
  matchOffsets,
  rowContent,
}: Omit<
  DiffScrollBodyProps,
  'showMinimap' | 'className' | 'testId' | 'hScrollBarRef' | 'hSpacerWidth'
>) {
  // Pointer handlers implement text/gutter selection; actionable checkboxes remain keyboard controls.
  return (
    // react-doctor-disable-next-line react-doctor/click-events-have-key-events, react-doctor/no-static-element-interactions
    <div
      id={scrollAreaId}
      ref={scrollCallbackRef}
      className={cn(
        'scroll-fade-none scrollbar-visible h-full min-h-0 relative',
        needsHScroll ? 'overflow-y-auto overflow-x-hidden' : 'overflow-auto',
        '[scrollbar-gutter:stable]',
      )}
      data-testid="diff-scroll-area"
      {...scrollAreaHandlers(rowContent.selectable, drag)}
    >
      {/* Sticky hunk header overlay */}
      {stickyHunk && (
        <StickyHunkHeader
          stickyHunk={stickyHunk}
          selectable={rowContent.selectable}
          hunkLineMap={rowContent.hunkLineMap}
          selectedLines={rowContent.selectedLines}
          onHunkToggle={rowContent.onHunkToggle}
          gutterWidth={rowContent.gutterWidth}
        />
      )}
      <DiffVirtualRows
        virtualizer={virtualizer}
        renderRows={renderRows}
        rowHeightMap={rowHeightMap}
        totalSize={totalSize}
        sizerText={sizerText}
        matchOffsets={matchOffsets}
        rowContent={rowContent}
      />
    </div>
  );
}

/**
 * The scrollable body of `VirtualDiff`: scroll frame, sticky hunk header,
 * virtualized rows and the single horizontal scrollbar of split/three-pane.
 */
export function DiffScrollBody({
  showMinimap,
  className,
  testId,
  scrollAreaId,
  scrollCallbackRef,
  hScrollBarRef,
  hSpacerWidth,
  needsHScroll,
  drag,
  stickyHunk,
  virtualizer,
  renderRows,
  rowHeightMap,
  totalSize,
  sizerText,
  matchOffsets,
  rowContent,
}: DiffScrollBodyProps) {
  return (
    <div
      className={cn('flex flex-col', showMinimap ? 'flex-1 min-w-0' : className)}
      data-testid={testId}
    >
      <div
        className="relative min-h-0 flex-1 overflow-hidden"
        style={{
          '--diff-scrollbar-gutter': '12px',
          '--vdiff-row-height': `${rowContent.rowHeight}px`,
        }}
        data-testid="diff-scroll-frame"
      >
        {/* Vertical scroll area */}
        <DiffScrollArea
          scrollAreaId={scrollAreaId}
          scrollCallbackRef={scrollCallbackRef}
          needsHScroll={needsHScroll}
          drag={drag}
          stickyHunk={stickyHunk}
          virtualizer={virtualizer}
          renderRows={renderRows}
          rowHeightMap={rowHeightMap}
          totalSize={totalSize}
          sizerText={sizerText}
          matchOffsets={matchOffsets}
          rowContent={rowContent}
        />
      </div>
      {/* Single horizontal scrollbar for split/three-pane mode */}
      {needsHScroll && <DiffHScrollbar hScrollBarRef={hScrollBarRef} hSpacerWidth={hSpacerWidth} />}
    </div>
  );
}
