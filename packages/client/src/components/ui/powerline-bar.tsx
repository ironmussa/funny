import { ChevronDown, Copy } from 'lucide-react';
import * as React from 'react';

import { toast } from '@/components/ui/toast';
import { cn, ICON_SIZE } from '@/lib/utils';

import { HighlightText } from './highlight-text';
import { contrastText, darkenHex } from './project-chip';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip';

type PowerlineVariant = 'arrow' | 'chips' | 'plain';

function readThemeVariant(): PowerlineVariant {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue('--powerline-variant')
    .trim();
  if (raw === 'chips' || raw === 'plain') return raw;
  return 'arrow';
}

// One cached value and one observer for every bar on screen: the sidebar renders
// many, and reading computed style on each render would force style recalcs.
let cachedVariant: PowerlineVariant | null = null;
const variantListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

/** The theme class lives on `<html>`; re-read the variant whenever it changes. */
function subscribeThemeVariant(onChange: () => void): () => void {
  variantListeners.add(onChange);
  if (!themeObserver) {
    // Nothing watched the theme until now, so the cache may be stale; React
    // re-reads the snapshot after subscribing.
    cachedVariant = readThemeVariant();
    themeObserver = new MutationObserver(() => {
      const next = readThemeVariant();
      if (next === cachedVariant) return;
      cachedVariant = next;
      for (const listener of variantListeners) listener();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  return () => {
    variantListeners.delete(onChange);
    if (variantListeners.size === 0) {
      themeObserver?.disconnect();
      themeObserver = null;
      cachedVariant = null;
    }
  };
}

function themeVariantSnapshot(): PowerlineVariant {
  cachedVariant ??= readThemeVariant();
  return cachedVariant;
}

/** Read --powerline-variant from the current theme CSS (defaults to 'arrow'). */
function useThemeVariant(): PowerlineVariant {
  return React.useSyncExternalStore(subscribeThemeVariant, themeVariantSnapshot, () => 'arrow');
}

export interface PowerlineSegmentData {
  /** Unique key for React rendering */
  key: string;
  /** Optional Lucide icon component */
  icon?: React.ComponentType<{ className?: string }>;
  /** Text label for the segment */
  label: string;
  /** Background color as a hex string (e.g. '#7CB9E8') */
  color: string;
  /**
   * Fill for the icon in the `plain` variant, which has no background: the
   * project's color, so a project tells apart at a glance. Omit for a muted icon.
   */
  iconColor?: string;
  /** Text color — auto-calculated via contrastText() if omitted */
  textColor?: string;
  /** Custom tooltip text — defaults to the label if omitted */
  tooltip?: string;
  /**
   * In the `plain` variant, keep the label (up to 6rem) and let the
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
  /** Size variant */
  size?: 'sm' | 'md';
  /** Visual style: "arrow" (powerline chevrons), "chips" (rounded pills), or
   *  "plain" (monochrome text with separator, no colors).
   *  When omitted, falls back to the theme's --powerline-variant CSS variable (default: arrow). */
  variant?: PowerlineVariant;
  /** Active search query — when set, the matching substring of each segment
   *  label is highlighted with the shared {@link HighlightText} mark. */
  query?: string;
  /** Show a hover tooltip on each segment (default true). */
  tooltips?: boolean;
  /** Additional class names for the outer container */
  className?: string;
  'data-testid'?: string;
}

const sizeConfig = {
  // The height, text and icon every chip shares (Badge `stat-group`: h-chip,
  // chip-text, icon-chip), so a row of powerline and chips lines up.
  sm: {
    arrow: 6,
    height: 'h-chip',
    padding: 'px-1.5 py-0',
    text: 'chip-text leading-none',
    icon: ICON_SIZE.chip,
  },
  md: {
    arrow: 10,
    height: 'min-h-6',
    padding: 'px-2 py-0.5',
    text: 'text-compact leading-4',
    icon: ICON_SIZE.xs,
  },
} as const;

/**
 * Compute a drop-shadow-sm filter that gives the clipped arrow shape a visible
 * edge.  Uses a darkened shade of the segment's own color so the divider
 * blends naturally instead of appearing as a harsh white/black line.
 */
function arrowEdgeShadow(color: string): string {
  const darker = darkenHex(color, 0.35);
  return `drop-shadow(1px 0 0 ${darker})`;
}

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

function plainSegmentClass(segment: PowerlineSegmentData, isLast: boolean): string {
  return cn(
    'group/seg inline-flex min-w-0 items-center gap-1 text-muted-foreground',
    segment.keepLabel && !isLast && 'max-w-24 shrink-0',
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

export function PowerlineBar({
  segments,
  size = 'md',
  variant: variantProp,
  className,
  query,
  tooltips = true,
  ...props
}: PowerlineBarProps) {
  const themeVariant = useThemeVariant();
  const variant = variantProp ?? themeVariant;

  if (segments.length === 0) return null;
  const config = sizeConfig[size];

  // When a search query is active, mark the matching substring of the label;
  // otherwise render the bare string (HighlightText would no-op anyway).
  const renderLabel = (label: string) =>
    query?.trim() ? <HighlightText text={label} query={query} /> : label;

  const renderSegmentLabel = (segment: PowerlineSegmentData) => (
    <>
      <span
        className={cn(
          config.text,
          'truncate font-medium whitespace-nowrap',
          segment.emphasis && 'font-bold',
        )}
      >
        {renderLabel(segment.label)}
      </span>
      {segment.renderTrigger && <ChevronDown className={cn(config.icon, 'shrink-0 opacity-60')} />}
    </>
  );

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={cn(
          'inline-flex items-center min-w-0',
          variant === 'chips' && 'gap-1',
          variant === 'plain' && 'gap-1',
          className,
        )}
        data-testid={props['data-testid']}
      >
        {segments.map((segment, i) => {
          const isFirst = i === 0;
          const isLast = i === segments.length - 1;
          const textColor = segment.textColor || contrastText(segment.color);
          const Icon = segment.icon;
          const copyable = isCopyable(segment);
          const interaction = copyInteractionProps(copyable ? segment.copyValue : undefined);
          const testId = segmentTestId(segment);

          if (variant === 'plain') {
            return (
              <React.Fragment key={segment.key}>
                <SegmentWrapper segment={segment} tooltip={tooltips}>
                  <div
                    className={plainSegmentClass(segment, isLast)}
                    style={
                      segment.iconColor ? { '--segment-icon-color': segment.iconColor } : undefined
                    }
                    data-testid={testId}
                    {...interaction}
                  >
                    <SegmentIcon
                      Icon={Icon}
                      copyable={copyable}
                      className={cn(
                        config.icon,
                        segment.iconColor &&
                          'fill-[color:var(--segment-icon-color)] text-[color:var(--segment-icon-color)]',
                      )}
                    />
                    {renderSegmentLabel(segment)}
                  </div>
                </SegmentWrapper>
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className={cn(config.text, 'text-muted-foreground/50 select-none')}
                  >
                    /
                  </span>
                )}
              </React.Fragment>
            );
          }

          if (variant === 'chips') {
            return (
              <SegmentWrapper key={segment.key} segment={segment} tooltip={tooltips}>
                <div
                  className={cn(
                    'group/seg inline-flex items-center gap-0.5 min-w-0 rounded-full',
                    config.height,
                    config.padding,
                    copyable && 'cursor-pointer',
                  )}
                  style={{ backgroundColor: segment.color, color: textColor }}
                  data-testid={testId}
                  {...interaction}
                >
                  <SegmentIcon Icon={Icon} copyable={copyable} className={config.icon} />
                  {renderSegmentLabel(segment)}
                </div>
              </SegmentWrapper>
            );
          }

          return (
            <SegmentWrapper key={segment.key} segment={segment} tooltip={tooltips}>
              <div
                className={cn(
                  'group/seg relative inline-flex min-w-0 shrink',
                  copyable && 'cursor-pointer',
                )}
                style={{
                  zIndex: segments.length - i,
                  marginLeft: !isFirst ? `-${config.arrow}px` : undefined,
                  filter: !isLast ? arrowEdgeShadow(segment.color) : undefined,
                }}
                data-testid={testId}
                {...interaction}
              >
                <div
                  className={cn(
                    'inline-flex items-center gap-0.5 min-w-0 w-full',
                    config.height,
                    config.padding,
                    isFirst && 'rounded-l-sm',
                  )}
                  style={{
                    backgroundColor: segment.color,
                    color: textColor,
                    paddingRight: `calc(${config.arrow}px + 0.25rem)`,
                    paddingLeft: !isFirst ? `calc(${config.arrow}px + 0.375rem)` : undefined,
                    clipPath: `polygon(0 0, calc(100% - ${config.arrow}px) 0, 100% 50%, calc(100% - ${config.arrow}px) 100%, 0 100%)`,
                  }}
                >
                  <SegmentIcon Icon={Icon} copyable={copyable} className={config.icon} />
                  {renderSegmentLabel(segment)}
                </div>
              </div>
            </SegmentWrapper>
          );
        })}
      </div>
    </TooltipProvider>
  );
}
