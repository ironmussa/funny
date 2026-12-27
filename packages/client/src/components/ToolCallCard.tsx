import type { JsonObject } from '@funny/shared/json';
import { omittedToolOutputChars } from '@funny/shared/tool-output';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useToolCallRunning } from '@/components/thread/pending-tool-calls-context';
import { dispatchToolCard } from '@/components/tool-cards/dispatch';
import { GenericToolCard } from '@/components/tool-cards/GenericToolCard';
import {
  TruncatedOutputProvider,
  type ToolOutputTruncation,
} from '@/components/tool-cards/truncated-output';
import { useToolCallTime } from '@/components/tool-cards/use-tool-call-time';
import {
  formatInput,
  getFilePath,
  getSummary,
  getToolLabel,
  getTodos,
  isTodoToolName,
  makeRelativePath,
  useCurrentProjectPath,
} from '@/components/tool-cards/utils';
import { useToolCallFullOutput } from '@/data/tool-outputs/hooks';
import { stripAnsi } from '@/lib/ansi-to-html';
import {
  composeTruncatedOutput,
  formatOutputSize,
  isTruncatedToolOutput,
} from '@/lib/tool-output-view';
import { useOptionalThreadId } from '@/stores/thread-context';

interface ToolCallCardProps {
  /** The tool call's id: tells whether it is still in progress. */
  id?: string;
  name: string;
  input: string | JsonObject;
  /** The output, or only its head when `outputTruncated`. */
  output?: string;
  /** A truncated output's last characters (`@funny/shared/tool-output`). */
  outputTail?: string;
  outputTruncated?: boolean;
  /** A truncated output's whole length. */
  outputLength?: number;
  author?: string;
  onRespond?: (answer: string) => void;
  /** When true, hides the tool label (used inside ToolCallGroup to avoid redundancy) */
  hideLabel?: boolean;
  /** The call is a row of an open ToolCallGroup. */
  inGroup?: boolean;
  /** Plan text from the parent assistant message (for ExitPlanMode) */
  planText?: string;
  /** Nested tool calls from a subagent (Task tool) */
  childToolCalls?: any[];
  /** ISO timestamp of when this tool call was executed */
  timestamp?: string;
}

function normalizeProviderErrorText(text: string): string {
  return stripAnsi(text).replace(/\r\n/g, '\n').trim();
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function shouldSuppressDuplicateProviderErrorOutput(
  name: string,
  parsed: JsonObject,
  output: string | undefined,
): boolean {
  if (name !== 'ProviderError' || !output || !isString(parsed.error)) return false;
  return normalizeProviderErrorText(parsed.error) === normalizeProviderErrorText(output);
}

/**
 * A truncated output's card: shows the head, a marker and the tail, and loads
 * the whole output (`threads.toolCallOutput`) when the user asks for it in
 * the card's output area. The whole text stays in the query cache, never in
 * the thread payload.
 */
function TruncatedToolCallCard(props: ToolCallCardProps) {
  const { t } = useTranslation();
  const { id, output, outputTail, outputTruncated, outputLength } = props;
  const threadId = useOptionalThreadId();
  const [wantFull, setWantFull] = useState(false);
  const full = useToolCallFullOutput(threadId, id, wantFull);
  const fields = useMemo(
    () => ({ output, outputTail, outputTruncated, outputLength }),
    [output, outputTail, outputTruncated, outputLength],
  );
  const composed = useMemo(
    () => composeTruncatedOutput(fields, (size) => t('tools.outputOmitted', { size })),
    [fields, t],
  );
  const loaded = full.output !== undefined;
  const { failed, loading, retry } = full;
  const loadFull = useCallback(() => (failed ? retry() : setWantFull(true)), [failed, retry]);
  const omitted = omittedToolOutputChars(fields);
  const truncation = useMemo<ToolOutputTruncation | null>(
    () =>
      loaded || !id || !threadId
        ? null
        : { toolCallId: id, omittedSize: formatOutputSize(omitted), loading, failed, loadFull },
    [loaded, id, threadId, omitted, loading, failed, loadFull],
  );
  return (
    <TruncatedOutputProvider value={truncation}>
      <ToolCallCardBody {...props} output={loaded ? full.output : composed} />
    </TruncatedOutputProvider>
  );
}

export const ToolCallCard = memo(
  function ToolCallCard(props: ToolCallCardProps) {
    if (isTruncatedToolOutput(props)) return <TruncatedToolCallCard {...props} />;
    // A whole output: no notice, even nested in a truncated Task card's output.
    return (
      <TruncatedOutputProvider value={null}>
        <ToolCallCardBody {...props} />
      </TruncatedOutputProvider>
    );
  },
  (prev, next) => {
    return (
      prev.name === next.name &&
      prev.input === next.input &&
      prev.output === next.output &&
      prev.outputTail === next.outputTail &&
      prev.outputLength === next.outputLength &&
      prev.author === next.author &&
      prev.hideLabel === next.hideLabel &&
      prev.inGroup === next.inGroup &&
      !!prev.onRespond === !!next.onRespond &&
      prev.planText === next.planText &&
      prev.childToolCalls === next.childToolCalls &&
      prev.timestamp === next.timestamp
    );
  },
);

function ToolCallCardBody({
  id,
  name,
  input,
  output,
  author,
  onRespond,
  hideLabel,
  inGroup,
  planText,
  childToolCalls,
  timestamp,
}: ToolCallCardProps) {
  const running = useToolCallRunning(id);
  const parsed = useMemo(() => formatInput(input), [input]);
  const generic = useGenericCardFields(name, parsed);
  const displayTime = useToolCallTime(timestamp, running);
  const displayOutput = useMemo(
    () => (shouldSuppressDuplicateProviderErrorOutput(name, parsed, output) ? undefined : output),
    [name, parsed, output],
  );

  const specialized = dispatchToolCard({
    name,
    parsed,
    output: displayOutput,
    running,
    author,
    onRespond,
    hideLabel,
    inGroup,
    planText,
    childToolCalls,
    displayTime,
    timestamp,
    renderToolCall: (childTc, hideChildLabel) => (
      <ToolCallCard
        key={childTc.id}
        id={childTc.id}
        name={childTc.name}
        input={childTc.input}
        output={childTc.output}
        outputTail={childTc.outputTail}
        outputTruncated={childTc.outputTruncated}
        outputLength={childTc.outputLength}
        author={childTc.author}
        hideLabel={hideChildLabel}
        inGroup={hideChildLabel !== undefined}
        timestamp={childTc.timestamp}
      />
    ),
  });
  if (specialized) return specialized;

  return (
    <GenericToolCard
      name={name}
      parsed={parsed}
      output={displayOutput}
      running={running}
      onRespond={onRespond}
      hideLabel={hideLabel}
      displayTime={displayTime}
      label={generic.label}
      summary={generic.summary}
      filePath={generic.filePath}
      displayPath={generic.displayPath}
      isTodo={generic.isTodo}
      todos={generic.todos}
    />
  );
}

/** What the generic card's header shows: the tool's label, its summary and file, its todos. */
function useGenericCardFields(name: string, parsed: ReturnType<typeof formatInput>) {
  const { t } = useTranslation();
  const isTodo = isTodoToolName(name);
  const label = getToolLabel(isTodo ? 'TodoWrite' : name, t);
  const rawSummary = getSummary(isTodo ? 'TodoWrite' : name, parsed, t);
  // `getSummary` is typed `string | null`, but its `as string` casts are unsafe:
  // a tool's input field can be a non-string (e.g. a number from an MCP tool), and
  // that value flows through untouched. Only run ANSI stripping on real strings —
  // calling `.replace` on a non-string throws and crashes the whole thread view.
  const summary = useMemo(
    () => (isString(rawSummary) ? stripAnsi(rawSummary) : rawSummary),
    [rawSummary],
  );

  const todos = isTodo ? getTodos(parsed) : null;
  const filePath = getFilePath(name, parsed);
  const projectPath = useCurrentProjectPath();
  const displayPath = filePath ? makeRelativePath(filePath, projectPath) : null;
  return { label, summary, filePath, displayPath, isTodo, todos };
}
