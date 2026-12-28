import type { JsonObject } from '@funny/shared/json';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

import { bashDescription, bashOptions } from './call-details';
import { showsCallSummary } from './call-summary';
import { CallOptions } from './CallOptions';
import { CommandOutput } from './CommandOutput';
import { unwrapShellCommand } from './format-utils';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_HEADER,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
} from './ToolCardHeaderParts';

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

/** Over the open card's command: what the agent says it does, and the options it set. */
function BashCallDetails({ parsed }: { parsed: JsonObject }) {
  const description = bashDescription(parsed);
  const options = bashOptions(parsed);
  if (!description && !Object.values(options).some(Boolean)) return null;
  return (
    <div className="space-y-1.5 px-3 pt-2" data-testid="bash-card-details">
      {description && <p className="text-foreground text-sm wrap-anywhere">{description}</p>}
      <CallOptions {...options} />
    </div>
  );
}

/**
 * A shell command. Collapsed, its header says what the command does in the
 * agent's words, also once it finished; without a description it shows the
 * command, only where `showsCallSummary` says so.
 */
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
  const description = useMemo(() => bashDescription(parsed), [parsed]);
  const summary =
    description ?? (showsCallSummary({ running, expanded, hideLabel }) ? command : null);

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={cn(
          TOOL_CARD_HEADER,
          'flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1 text-left text-sm',
        )}
      >
        {!hideLabel && <ToolCardTitle>{t('tools.runCommand')}</ToolCardTitle>}
        <ToolCardChevron expanded={expanded} />
        {summary && !expanded && (
          <ToolCardSummary
            text={summary}
            mono={!description}
            tooltipCode={!description && command ? { code: command, language: 'bash' } : null}
            className="flex-1"
          />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {displayTime && <ToolCardTime running={running}>{displayTime}</ToolCardTime>}
          {running && <Spinner data-testid="bash-card-running" size="sm" tone="muted" />}
        </span>
      </button>
      {expanded && command && (
        <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
          <BashCallDetails parsed={parsed} />
          <CommandOutput command={command} output={output} running={running} />
        </ToolContentArea>
      )}
    </div>
  );
}
