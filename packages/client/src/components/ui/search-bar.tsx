import { ArrowDown, ArrowUp, CaseSensitive, Regex, Search, WholeWord, X } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface SearchBarProps {
  /** Current query string */
  query: string;
  /** Called when the user types */
  onQueryChange: (query: string) => void;
  /** Total number of matches (or filtered results, depending on context) */
  totalMatches: number;
  /** Current match index (0-based). Required when `onPrev`/`onNext` are provided; ignored otherwise. */
  currentIndex?: number;
  /** Go to the previous match. Omit to hide the prev button (e.g. list filters). */
  onPrev?: () => void;
  /** Go to the next match. Omit to hide the next button (e.g. list filters). */
  onNext?: () => void;
  /** Close the search bar. When omitted, the close button is hidden. */
  onClose?: () => void;
  /** Show a loading spinner */
  loading?: boolean;
  /** Placeholder text */
  placeholder?: string;
  /** Show a search icon on the left */
  showIcon?: boolean;
  /** Additional class names for the container */
  className?: string;
  /** Prefix for data-testid attributes */
  testIdPrefix?: string;
  /** Auto-focus the input on mount */
  autoFocus?: boolean;
  /** Current case-sensitive state. When `onCaseSensitiveChange` is provided, a toggle is shown. */
  caseSensitive?: boolean;
  /** Called when the user toggles case sensitivity. Pass to enable the toggle button. */
  onCaseSensitiveChange?: (value: boolean) => void;
  /** Current whole-word state. When `onWholeWordChange` is provided, a toggle is shown. */
  wholeWord?: boolean;
  /** Called when the user toggles whole-word matching. Pass to enable the toggle button. */
  onWholeWordChange?: (value: boolean) => void;
  /** Current regex state. When `onRegexChange` is provided, a toggle is shown. */
  regex?: boolean;
  /** Called when the user toggles regex matching. Pass to enable the toggle button. */
  onRegexChange?: (value: boolean) => void;
  /**
   * Override the result label (e.g. "12 / 50" for list filters).
   * If omitted, the label is computed from `currentIndex`/`totalMatches`.
   */
  resultLabel?: string;
  /** Forward additional key events from the input (e.g. ArrowUp/Down for list nav) */
  onInputKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  /** Forward a ref to the input element */
  inputRef?: React.Ref<HTMLInputElement>;
  /** `floating`: a find bar hanging from the top edge of a pane, over its content. */
  variant?: keyof typeof SEARCH_BAR_VARIANT;
}

const SEARCH_BAR_VARIANT = {
  default: '',
  floating: 'rounded-b-lg border border-t-0 border-border bg-popover px-2 py-1.5 shadow-md',
  // A find bar over an editor or terminal, framed on every side.
  overlay: 'rounded-md border border-border bg-popover px-2 py-1 shadow-md',
  'overlay-compact': 'rounded-md border border-border bg-popover px-1.5 py-1 shadow-md',
  // A thread's find bar floating inside a live column, framed on every side.
  'column-overlay': 'rounded-md border border-border bg-popover px-2 py-1.5 shadow-md',
  // A filter field in a toolbar (28px, the `xs` size), framed like an input on a transparent background.
  outline: 'h-7 rounded-md border border-input bg-transparent px-2',
  // A search field in a form (32px, the `sm` size), the height and text of an input.
  field:
    'h-8 rounded-md border border-input bg-background px-3 [&_input]:h-full [&_input]:px-0 [&_input]:text-sm',
} as const;

export function SearchBar({
  query,
  onQueryChange,
  currentIndex,
  totalMatches,
  onPrev,
  onNext,
  onClose,
  loading = false,
  placeholder = 'Search...',
  showIcon = true,
  className,
  testIdPrefix = 'search',
  autoFocus = true,
  caseSensitive = false,
  onCaseSensitiveChange,
  wholeWord = false,
  onWholeWordChange,
  regex = false,
  onRegexChange,
  resultLabel,
  onInputKeyDown,
  inputRef: externalInputRef,
  variant = 'default',
}: SearchBarProps) {
  const internalInputRef = useRef<HTMLInputElement>(null);
  // SAFETY: the <Input> holding internalInputRef is always rendered, and React attaches a child's
  // ref before it runs this parent's imperative handle, so current is the input element here.
  useImperativeHandle(externalInputRef, () => internalInputRef.current as HTMLInputElement, []);

  useEffect(() => {
    if (autoFocus) {
      requestAnimationFrame(() => internalInputRef.current?.focus());
    }
  }, [autoFocus]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Escape' && onClose) {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Enter' && (onPrev || onNext)) {
        e.preventDefault();
        if (e.shiftKey) onPrev?.();
        else onNext?.();
        return;
      }
      if (e.altKey && (e.key === 'c' || e.key === 'C') && onCaseSensitiveChange) {
        e.preventDefault();
        onCaseSensitiveChange(!caseSensitive);
        return;
      }
      if (e.altKey && (e.key === 'w' || e.key === 'W') && onWholeWordChange) {
        e.preventDefault();
        onWholeWordChange(!wholeWord);
        return;
      }
      if (e.altKey && (e.key === 'r' || e.key === 'R') && onRegexChange) {
        e.preventDefault();
        onRegexChange(!regex);
        return;
      }
      onInputKeyDown?.(e);
    },
    [
      onPrev,
      onNext,
      onClose,
      onInputKeyDown,
      onCaseSensitiveChange,
      caseSensitive,
      onWholeWordChange,
      wholeWord,
      onRegexChange,
      regex,
    ],
  );

  const showNav = !!(onPrev || onNext);

  const computedLabel = showNav
    ? `${totalMatches > 0 && currentIndex != null && currentIndex >= 0 ? currentIndex + 1 : 0}/${totalMatches}`
    : query && totalMatches > 0
      ? `${totalMatches}`
      : `0`;
  const label = resultLabel ?? computedLabel;

  return (
    // Blank-bar clicks only forward focus to the nested input; this layout wrapper is not a control.
    // react-doctor-disable-next-line react-doctor/no-static-element-interactions
    <div
      className={cn('flex items-center gap-1.5', SEARCH_BAR_VARIANT[variant], className)}
      onClick={(e) => {
        if (e.target === e.currentTarget) internalInputRef.current?.focus();
      }}
      data-testid={`${testIdPrefix}-bar`}
    >
      {showIcon && <Search className="text-muted-foreground size-3.5 shrink-0" />}
      <Input
        ref={internalInputRef}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className="h-7 flex-1 rounded-none border-none bg-transparent text-xs shadow-none outline-hidden"
        data-testid={`${testIdPrefix}-input`}
      />
      <span aria-hidden={!loading} className="flex size-3.5 shrink-0 items-center justify-center">
        {loading && <Spinner size="sm" tone="muted" />}
      </span>
      <span
        className="text-muted-foreground min-w-10 shrink-0 text-center text-xs tabular-nums"
        data-testid={`${testIdPrefix}-count`}
      >
        {label}
      </span>
      {onCaseSensitiveChange && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onCaseSensitiveChange(!caseSensitive)}
              aria-pressed={caseSensitive}
              className={cn(caseSensitive && 'bg-accent text-accent-foreground')}
              data-testid={`${testIdPrefix}-case-sensitive`}
            >
              <CaseSensitive className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{`Match case (${caseSensitive ? 'on' : 'off'}) - Alt+C`}</TooltipContent>
        </Tooltip>
      )}
      {onWholeWordChange && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onWholeWordChange(!wholeWord)}
              aria-pressed={wholeWord}
              className={cn(wholeWord && 'bg-accent text-accent-foreground')}
              data-testid={`${testIdPrefix}-whole-word`}
            >
              <WholeWord className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{`Match whole word (${wholeWord ? 'on' : 'off'}) - Alt+W`}</TooltipContent>
        </Tooltip>
      )}
      {onRegexChange && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onRegexChange(!regex)}
              aria-pressed={regex}
              className={cn(regex && 'bg-accent text-accent-foreground')}
              data-testid={`${testIdPrefix}-regex`}
            >
              <Regex className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{`Use regular expression (${regex ? 'on' : 'off'}) - Alt+R`}</TooltipContent>
        </Tooltip>
      )}
      {showNav && (
        <>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onPrev}
            disabled={!onPrev || totalMatches === 0}
            data-testid={`${testIdPrefix}-prev`}
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onNext}
            disabled={!onNext || totalMatches === 0}
            data-testid={`${testIdPrefix}-next`}
          >
            <ArrowDown className="size-3.5" />
          </Button>
        </>
      )}
      {onClose && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          data-testid={`${testIdPrefix}-close`}
        >
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
