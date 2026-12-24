import { TruncatedText } from '@/components/ui/truncated-text';
import { cn } from '@/lib/utils';

import { MAX_PREVIEW_CHARS } from './mcp-tool';

/** The start of a JSON object, or of an array of objects, arrays or strings (not `[INFO] …`). */
const JSON_START_RE = /^(?:\{\s*["}]|\[\s*[[{"\]])/;

/** First non-empty line of a plain output, for the collapsed card. */
export function firstOutputLine(output: string): string | null {
  const line = output
    .split('\n')
    .find((l) => l.trim())
    ?.trim();
  if (!line) return null;
  return line.length > MAX_PREVIEW_CHARS ? line.slice(0, MAX_PREVIEW_CHARS) + '…' : line;
}

/**
 * The result's first line under a collapsed card's header. The card's toggle
 * lies under it, so a click on the text toggles through `onClick`.
 */
export function OutputPreviewLine({
  text,
  onClick,
  className,
}: {
  text: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <div className="pointer-events-none relative z-10 -mt-0.5 px-3 pb-1.5">
      <p className={cn('flex min-w-0 gap-[1ch] font-mono text-xs leading-tight', className)}>
        <span aria-hidden="true">→</span>
        <TruncatedText
          text={text}
          tone="inherit"
          tooltipCode={JSON_START_RE.test(text) ? { code: text, language: 'json' } : null}
          onClick={onClick}
          data-testid="tool-output-preview"
        />
      </p>
    </div>
  );
}
