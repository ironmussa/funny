import { ChevronDown, Copy } from 'lucide-react';
import * as React from 'react';

import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

import { HighlightText } from './highlight-text';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip';

/** The key of the segment that names a project, which has its own font. */
const PROJECT_SEGMENT_KEY = 'project';

export interface PowerlineSegmentData {
  /** Unique key for React rendering; `project` for the one that names a project */
  key: string;
  /** Optional Lucide icon component */
  icon?: React.ComponentType<{ className?: string }>;
  /** Text label for the segment */
  label: string;
  /**
   * Color of the icon (hex): the project's, so a project tells apart at a
   * glance. Omit for a muted icon.
   */
  iconColor?: string;
  /** Draw the colored icon as lines: one whose detail a fill would hide. */
  iconOutline?: boolean;
  /** Custom tooltip text — defaults to the label if omitted */
  tooltip?: React.ReactNode;
  /**
   * Keep the label (up to 6rem) and let the
   * segments after it shrink: a long branch beside it would cut it to one letter.
   */
  keepLabel?: boolean;
  /** Render the label bold to mark it as the active/current segment. */
  emphasis?: boolean;
  /**
   * When set, the segment becomes interactive: hovering swaps its icon for a
   * copy glyph and clicking copies this string to the clipboard.
   */
  copyValue?: string;
  /** Optional external repository link. Takes precedence over click-to-copy. */
  href?: string;
  /** Compose a picker around the styled, keyboard-focusable segment button. */
  renderTrigger?: (trigger: React.ReactElement) => React.ReactNode;
  testId?: string;
}

export interface PowerlineBarProps {
  /** Ordered array of segments to render left-to-right */
  segments: PowerlineSegmentData[];
  /** Active search query — when set, the matching substring of each segment
   *  label is highlighted with the shared {@link HighlightText} mark. */
  query?: string;
  /** Show a hover tooltip on each segment (default true). */
  tooltips?: boolean;
  /**
   * Never cut a label (inside a tooltip, which is there to be read): a segment that does not fit
   * beside the others goes to a line of its own, and wraps only when it is longer than that line.
   */
  fullLabels?: boolean;
  /** Buttons about the last segment (copy its name): they stay beside it on whatever line it takes. */
  trailing?: React.ReactNode;
  /** Additional class names for the outer container */
  className?: string;
  'data-testid'?: string;
}

// `leading-tight`, not `leading-none`: the label truncates, which would cut its descenders.
// The size of the interface's text around it (a tooltip's lines, the prompt's model), not the chips'.
const TEXT_CLASS = 'font-mono text-xs leading-tight';
// A project's name is a word to read: the font it has in the sidebar's Activity. A branch is a
// literal identifier, in monospace.
const PROJECT_TEXT_CLASS = 'font-sans text-xs leading-tight font-semibold';
const ICON_CLASS = 'icon-xs';

function copyToClipboard(value: string) {
  void navigator.clipboard.writeText(value);
  toast.success('Copied to clipboard');
}

/**
 * Renders a segment's icon. When the segment is copyable, the original icon is
 * swapped for a {@link Copy} glyph on hover (scoped to the segment via the
 * `group/seg` hover group).
 */
function SegmentIcon({
  Icon,
  copyable,
  className,
}: {
  Icon?: React.ComponentType<{ className?: string }>;
  copyable: boolean;
  className: string;
}) {
  if (copyable) {
    return (
      <>
        {Icon && (
          <Icon className={cn(className, 'shrink-0 group-hover/seg:hidden')} aria-hidden="true" />
        )}
        <Copy
          className={cn(className, 'hidden shrink-0 group-hover/seg:block', !Icon && 'block')}
          aria-hidden="true"
        />
      </>
    );
  }
  return Icon ? <Icon className={cn(className, 'shrink-0')} aria-hidden="true" /> : null;
}

/** Build the interaction props (click/keyboard to copy) for a copyable segment. */
function copyInteractionProps(value: string | undefined) {
  if (!value) return {};
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      copyToClipboard(value);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        copyToClipboard(value);
      }
    },
  };
}

/** Links and pickers own the click, so only plain segments copy. */
function isCopyable(segment: PowerlineSegmentData): boolean {
  return !!segment.copyValue && !segment.href && !segment.renderTrigger;
}

function segmentClass(segment: PowerlineSegmentData, isLast: boolean, fullLabels: boolean): string {
  return cn(
    'group/seg inline-flex min-w-0 items-center gap-1 text-muted-foreground',
    // A whole label wraps at any character: without this, a long branch breaks the project's name.
    segment.keepLabel && !isLast && (fullLabels ? 'max-w-1/2 shrink-0' : 'max-w-24 shrink-0'),
    segment.renderTrigger && 'phone:min-h-touch',
    isCopyable(segment) && 'cursor-pointer hover:text-foreground',
  );
}

function segmentTestId(segment: PowerlineSegmentData): string {
  return segment.testId ?? `powerline-segment-${segment.key}`;
}

function SegmentWrapper({
  segment,
  tooltip = true,
  children,
}: {
  segment: PowerlineSegmentData;
  tooltip?: boolean;
  children: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
}) {
  const interactiveClass = cn(children.props.className, 'focus-ring-outset');
  if (segment.renderTrigger) {
    const button = <button {...children.props} type="button" className={interactiveClass} />;
    if (!tooltip) return segment.renderTrigger(button);
    // The picker (`renderTrigger`) may be a whole component, so the tooltip's root goes around
    // it and the button itself is the tooltip trigger the picker's own trigger renders.
    return (
      <Tooltip>
        {segment.renderTrigger(<TooltipTrigger asChild>{button}</TooltipTrigger>)}
        <TooltipContent>{segment.tooltip || segment.label}</TooltipContent>
      </Tooltip>
    );
  }
  const content = segment.href ? (
    <a
      {...children.props}
      className={interactiveClass}
      href={segment.href}
      target="_blank"
      rel="noopener noreferrer"
    />
  ) : (
    children
  );
  if (!tooltip) return content;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{content}</TooltipTrigger>
      <TooltipContent>{segment.tooltip || segment.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Where something works, as segments of muted text separated by slashes
 * (project / branch). It has one look in the whole app: no backgrounds, and
 * color only on the project's icon.
 */
export function PowerlineBar({
  segments,
  className,
  query,
  tooltips = true,
  fullLabels = false,
  trailing,
  ...props
}: PowerlineBarProps) {
  if (segments.length === 0) return null;

  // When a search query is active, mark the matching substring of the label;
  // otherwise render the bare string (HighlightText would no-op anyway).
  const renderLabel = (label: string) =>
    query?.trim() ? <HighlightText text={label} query={query} /> : label;

  const renderSegmentLabel = (segment: PowerlineSegmentData) => (
    <>
      <span
        className={cn(
          segment.key === PROJECT_SEGMENT_KEY ? PROJECT_TEXT_CLASS : cn(TEXT_CLASS, 'font-medium'),
          fullLabels ? 'wrap-anywhere' : 'truncate whitespace-nowrap',
          segment.emphasis && 'font-bold',
        )}
      >
        {renderLabel(segment.label)}
      </span>
      {segment.renderTrigger && <ChevronDown className={cn(ICON_CLASS, 'shrink-0 opacity-60')} />}
    </>
  );

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={cn(
          'inline-flex min-w-0 items-center gap-1',
          fullLabels && 'flex-wrap',
          className,
        )}
        data-testid={props['data-testid']}
      >
        {segments.map((segment, i) => {
          const isLast = i === segments.length - 1;
          const copyable = isCopyable(segment);
          const part = (
            <SegmentWrapper segment={segment} tooltip={tooltips}>
              <div
                className={segmentClass(segment, isLast, fullLabels)}
                style={
                  segment.iconColor ? { '--segment-icon-color': segment.iconColor } : undefined
                }
                data-testid={segmentTestId(segment)}
                {...copyInteractionProps(copyable ? segment.copyValue : undefined)}
              >
                <SegmentIcon
                  Icon={segment.icon}
                  copyable={copyable}
                  className={cn(
                    ICON_CLASS,
                    segment.iconColor && 'text-[color:var(--segment-icon-color)]',
                    segment.iconColor &&
                      !segment.iconOutline &&
                      'fill-[color:var(--segment-icon-color)]',
                  )}
                />
                {renderSegmentLabel(segment)}
              </div>
            </SegmentWrapper>
          );
          return (
            <React.Fragment key={segment.key}>
              {isLast && trailing ? (
                <span className="inline-flex min-w-0 items-center gap-1">
                  {part}
                  {trailing}
                </span>
              ) : (
                part
              )}
              {!isLast && (
                <span
                  aria-hidden="true"
                  className={cn(TEXT_CLASS, 'text-muted-foreground/50 select-none')}
                >
                  /
                </span>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </TooltipProvider>
  );
}
