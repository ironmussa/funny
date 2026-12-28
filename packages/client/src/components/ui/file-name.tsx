import { fileFilterRanges } from '@funny/shared/file-filter';

import { cn } from '@/lib/utils';

import { HighlightText } from './highlight-text';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

/**
 * Longest suffix kept whole as an extension. The extension never shrinks, so
 * a longer one (a dotfile path, `a.very-long-suffix`) truncates with the stem.
 */
const MAX_EXTENSION_LENGTH = 12;

/** Index where the kept-whole extension starts, or `name.length` for none. */
export function extensionStart(name: string, preserveExtension: boolean): number {
  const lastDot = name.lastIndexOf('.');
  const isExtension =
    preserveExtension &&
    lastDot > 0 &&
    lastDot < name.length - 1 &&
    name.length - lastDot <= MAX_EXTENSION_LENGTH;
  return isExtension ? lastDot : name.length;
}

/** Truncate the basename while reserving space for the file extension. */
export function FileName({
  name,
  path = name,
  query = '',
  className,
  preserveExtension = true,
  font = 'default',
  textSize = 'default',
}: {
  name: string;
  /** The path that ends in `name`, which a `query` with folders (`src/*.ts`) matches. */
  path?: string;
  /** The file filter whose matches are highlighted (`@funny/shared/file-filter`). */
  query?: string;
  className?: string;
  preserveExtension?: boolean;
  /** `explorer`: the file explorer's monospace font. */
  font?: 'default' | 'explorer';
  textSize?: 'default' | 'xs';
}) {
  const split = extensionStart(name, preserveExtension);
  const matches = query.trim() ? fileFilterRanges(path, query, path.length - name.length) : [];
  const stemRanges = matches
    .filter(({ start }) => start < split)
    .map(({ start, end }) => ({ start, end: Math.min(end, split) }));
  const extensionRanges = matches
    .filter(({ end }) => end > split)
    .map(({ start, end }) => ({ start: Math.max(start, split) - split, end: end - split }));

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'flex min-w-0 flex-1 items-baseline',
            font === 'explorer' && 'font-mono-explorer',
            textSize === 'xs' && 'text-xs',
            className,
          )}
        >
          <HighlightText
            text={name.slice(0, split)}
            ranges={stemRanges}
            className="min-w-0 truncate"
          />
          {split < name.length && (
            <HighlightText
              text={name.slice(split)}
              ranges={extensionRanges}
              className="shrink-0 whitespace-nowrap"
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-sm break-all">
        {name}
      </TooltipContent>
    </Tooltip>
  );
}
