import type { JsonObject } from '@funny/shared/json';
import { ChevronRight, Loader2, Terminal } from 'lucide-react';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { CommandOutput } from './CommandOutput';
import { unwrapShellCommand } from './format-utils';
import { ToolContentArea } from './MobileContentPreview';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** A primitive that `String()` prints as itself. */
function isPrintablePrimitive(value: unknown): value is number | boolean | bigint {
  return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint';
}

/** The call's `command` as text: a string unwrapped from its shell, anything else as JSON. */
function commandToText(parsed: { command?: unknown }): string | null {
  const command = parsed.command;
  if (isString(command)) return unwrapShellCommand(command);
  if (command == null) return null;
  if (isPrintablePrimitive(command)) {
    return String(command);
  }

  try {
    return JSON.stringify(command, null, 2) ?? String(command);
  } catch {
    return String(command);
  }
}

export function BashCard({
  parsed,
  output,
  running = false,
  author,
  hideLabel,
  displayTime,
}: {
  parsed: JsonObject;
  output?: string;
  /** The command is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  author?: string;
  hideLabel?: boolean;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(author === 'shell');
  const command = useMemo(() => commandToText(parsed), [parsed]);

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="hover:bg-accent/30 flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1.5 text-left text-xs"
      >
        <ChevronRight
          className={cn('icon-xs shrink-0 text-muted-foreground', expanded && 'rotate-90')}
        />
        {!hideLabel && <Terminal className="icon-xs text-muted-foreground shrink-0" />}
        {!hideLabel && (
          <span className="text-foreground shrink-0 font-mono font-medium">
            {t('tools.runCommand')}
          </span>
        )}
        {!expanded && command && (
          <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs">
            {command}
          </span>
        )}
        {displayTime && (
          <span className="text-muted-foreground/50 text-2xs ml-auto shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
        {/* Open, the spinner sits beside "Waiting for output…" instead. */}
        {running && !expanded && (
          <Loader2
            data-testid="bash-card-running"
            className="icon-xs text-muted-foreground shrink-0 animate-spin"
          />
        )}
      </button>
      {expanded && command && (
        <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
          <CommandOutput command={command} output={output} running={running} />
        </ToolContentArea>
      )}
    </div>
  );
}
