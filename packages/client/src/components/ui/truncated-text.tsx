import {
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from 'react';

import { cn } from '@/lib/utils';

import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';
import { TooltipCode, type TooltipCodeProps } from './tooltip-code';

/** The most text the tooltip holds; it shows its first lines only. */
const MAX_TOOLTIP_CHARS = 2000;

const TONE_CLASSES = {
  muted: 'text-muted-foreground',
  /** The color of the text around it. */
  inherit: '',
  /** In a tool card's header: the gray of `TOOL_CARD_TONE`. */
  toolHeader: 'text-muted-foreground/75 group-hover/tool-header:text-muted-foreground',
  toolHeaderLink:
    'text-muted-foreground/75 group-hover/tool-header:text-muted-foreground hover:text-primary hover:underline',
} as const;

function isCut(element: HTMLElement | null): boolean {
  return !!element && element.scrollWidth > element.clientWidth;
}

type TruncatedTextProps = Pick<
  ComponentPropsWithoutRef<typeof TooltipTrigger>,
  'className' | 'onClick'
> & {
  text: string;
  /** `text` drawn another way (highlighted), on the same line. */
  children?: ReactNode;
  /** Monospace, for an identifier or a command; false for prose. */
  mono?: boolean;
  tone?: keyof typeof TONE_CLASSES;
  /** The code the text stands for: the tooltip shows it highlighted instead of the text. */
  tooltipCode?: TooltipCodeProps | null;
  /** The whole of what the text names (a file's full path): the tooltip then opens even when the text fits. */
  fullText?: string | null;
  /** The element that shows the text, a `span` by default (a link, for a URL). */
  render?: ReactElement;
  'data-testid'?: string;
};

/**
 * One line of text, cut with an ellipsis where it does not fit. Its tooltip
 * shows the text whole, and opens only while the line is cut or has a
 * `fullText`.
 */
export function TruncatedText({
  text,
  children,
  mono = true,
  tone = 'muted',
  tooltipCode,
  fullText,
  render,
  className,
  onClick,
  ...props
}: TruncatedTextProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => setOpen(next && (!!fullText || isCut(triggerRef.current)))}
    >
      <TooltipTrigger
        ref={triggerRef}
        render={render ?? <span />}
        onClick={onClick}
        className={cn(
          'min-w-0 truncate',
          mono && 'font-mono',
          TONE_CLASSES[tone],
          // Its row may let the pointer through to a toggle under it.
          onClick && 'pointer-events-auto cursor-pointer',
          className,
        )}
        {...props}
      >
        {children ?? text}
      </TooltipTrigger>
      {tooltipCode ? (
        <TooltipContent>
          <TooltipCode {...tooltipCode} />
        </TooltipContent>
      ) : (
        <TooltipContent
          variant={mono ? 'mono' : 'default'}
          className="max-w-[min(32rem,calc(100vw-2rem))]"
        >
          <span className="line-clamp-12 wrap-anywhere whitespace-pre-wrap">
            {/* A tool's input can carry a number where a string is declared. */}
            {String(fullText || text).slice(0, MAX_TOOLTIP_CHARS)}
          </span>
        </TooltipContent>
      )}
    </Tooltip>
  );
}
