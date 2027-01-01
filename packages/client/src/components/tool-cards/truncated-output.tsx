import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * A truncated tool-call output (`@funny/shared/tool-output`) as the card that
 * shows it sees it: how much was left out, and the action that loads the
 * whole text (`threads.toolCallOutput`). Provided by `ToolCallCard` only for a
 * truncated output; the cards' output areas render `TruncatedOutputNotice`.
 */
export interface ToolOutputTruncation {
  toolCallId: string;
  /** The omitted part's size, formatted (`34 KB`). */
  omittedSize: string;
  loading: boolean;
  failed: boolean;
  /** Short enough to show whole without being asked for. */
  fitsWhole: boolean;
  loadFull: () => void;
}

const TruncationContext = createContext<ToolOutputTruncation | null>(null);

export function TruncatedOutputProvider({
  value,
  children,
}: {
  value: ToolOutputTruncation | null;
  children: ReactNode;
}) {
  return <TruncationContext.Provider value={value}>{children}</TruncationContext.Provider>;
}

/**
 * Loads the whole output while the card shows it, when it is short enough to
 * show whole. A longer one waits for the notice's button, and so does one that
 * failed to load.
 */
export function useWholeOutputWhile(shown: boolean): void {
  const truncation = useContext(TruncationContext);
  const waits = truncation?.fitsWhole && !truncation.loading && !truncation.failed;
  const load = shown && waits ? truncation.loadFull : undefined;
  useEffect(() => load?.(), [load]);
}

/**
 * The notice inside a card's output area when the shown output is truncated:
 * what was left out, and a button that loads the whole output. Renders
 * nothing for a whole output.
 */
export function TruncatedOutputNotice({ className }: { className?: string }) {
  const { t } = useTranslation();
  const truncation = useContext(TruncationContext);
  if (!truncation) return null;
  const { toolCallId, omittedSize, loading, failed, loadFull } = truncation;
  return (
    <div
      data-testid={`tool-output-truncated-${toolCallId}`}
      className={cn(
        'text-muted-foreground flex flex-wrap items-center gap-2 py-1 text-xs',
        className,
      )}
    >
      <span className={cn(failed && 'text-status-error')}>
        {failed
          ? t('tools.loadFullOutputFailed')
          : t('tools.outputTruncatedNotice', { size: omittedSize })}
      </span>
      <Button
        variant="outline"
        size="2xs"
        loading={loading}
        disabled={loading}
        onClick={(event) => {
          event.stopPropagation();
          loadFull();
        }}
        data-testid={`tool-output-load-full-${toolCallId}`}
      >
        {loading ? t('tools.loadingFullOutput') : t('tools.loadFullOutput')}
      </Button>
    </div>
  );
}
