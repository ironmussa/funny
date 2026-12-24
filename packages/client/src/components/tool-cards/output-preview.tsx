import { TruncatedText } from '@/components/ui/truncated-text';
import { cn } from '@/lib/utils';

import { MAX_PREVIEW_CHARS, mcpResultPreview, type McpResult } from './mcp-tool';

/** The start of a JSON object, or of an array of objects, arrays or strings (not `[INFO] …`). */
const JSON_START_RE = /^(?:\{\s*["}]|\[\s*[[{"\]])/;

const TOOL_ERROR_TAG = '<tool_use_error>';

/**
 * How a failed call's plain output starts: Claude's error tag, `Error: …`, or
 * an error code (`action-failed: …`, `policy-denied: …`). Most agents' outputs
 * are stored without a failure flag, so the text is all there is to go by.
 */
const ERROR_START_RE = /^(?:<tool_use_error>|error:|[a-z]+(?:-[a-z]+)+: )/i;

/**
 * The line a collapsed card shows of its result: only what went wrong. A
 * result that is not an error is seen by opening the card.
 */
export function errorPreview(output: string, result: McpResult | null = null): string | null {
  if (result?.isError) return mcpResultPreview(result);
  const line = result ? mcpResultPreview(result) : firstOutputLine(output);
  if (!line || !ERROR_START_RE.test(line)) return null;
  return line.replace(TOOL_ERROR_TAG, '').replace('</tool_use_error>', '');
}

/** First non-empty line of a plain output. */
function firstOutputLine(output: string): string | null {
  const line = output
    .split('\n')
    .find((l) => l.trim())
    ?.trim();
  if (!line) return null;
  return line.length > MAX_PREVIEW_CHARS ? line.slice(0, MAX_PREVIEW_CHARS) + '…' : line;
}

/**
 * A failed result's first line under a collapsed card's header. The card's toggle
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
