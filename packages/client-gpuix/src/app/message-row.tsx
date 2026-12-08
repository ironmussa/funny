/** One transcript message: text, tool calls and diffs. */

import type { ThreadWorkspaceData } from '@funny/client-core';
import { AssistantMessage, ConversationRow, UserMessageCard } from '@funny/gpuix-ui/conversation';
import { Icon } from '@funny/gpuix-ui/icon';
import { StatusCard } from '@funny/gpuix-ui/status-card';
import type { ToolCall } from '@funny/shared';
import { memo, type ReactElement, useCallback, useState } from 'react';

import {
  createMessageContentPreview,
  MESSAGE_CONTENT_COLLAPSED_CHARACTERS,
  nextMessageContentPreviewLength,
} from '../message-content-preview';
import { assistantMessageUsesRichPresentation } from '../message-render-mode';
import { nativeToolIcon, nativeToolLabel, nativeToolSummary } from '../tool-call-summary';
import {
  createToolOutputPreview,
  nextToolOutputPreviewLength,
  TOOL_OUTPUT_COLLAPSED_CHARACTERS,
  TOOL_OUTPUT_COLLAPSED_LINES,
} from '../tool-output-preview';
import { toolOutputDisplayText, truncatedToolOutputNotice } from '../tool-output-truncation';
import { NativeButton, useNativeColors } from './hooks';

/** Reads a tool call's whole output (`threads.toolCallOutput`) when the page holds it truncated. */
export type LoadFullToolOutput = (toolCallId: string) => Promise<string | null>;

function extractDiff(content: string): string | null {
  const match = /```diff\s*\n([\s\S]*?)```/.exec(content);
  return match?.[1]?.trim() || null;
}

/** Monospace face for literal identifiers (tool names, paths, commands), per host. */
const MONO_FONT_BY_PLATFORM = new Map<string, string>([
  ['win32', 'Consolas'],
  ['darwin', 'Menlo'],
]);
export const NATIVE_MONO_FONT = MONO_FONT_BY_PLATFORM.get(process.platform) ?? 'DejaVu Sans Mono';

/**
 * A tool call as the web client shows it: a one-line row (chevron, icon, the
 * tool's label and a summary of its input) that expands to its output.
 */
export const ToolCallBlock = memo(function ToolCallBlock({
  onLoadFullOutput,
  richContent,
  toolCall,
}: {
  onLoadFullOutput?: LoadFullToolOutput;
  richContent: boolean;
  toolCall: ToolCall;
}) {
  const colors = useNativeColors();
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((current) => !current), []);
  const running = !toolCall.output;
  const summary = nativeToolSummary(toolCall.name, toolCall.input);
  return (
    <ConversationRow style={{ paddingTop: 3, paddingBottom: 3 }}>
      <div
        testId={`tool-call-${toolCall.id}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 8,
          overflow: 'hidden',
        }}
      >
        <div
          testId={`tool-call-toggle-${toolCall.id}`}
          role="button"
          aria-expanded={expanded}
          aria-label={`${nativeToolLabel(toolCall.name)} ${summary ?? ''}`.trim()}
          tabIndex={0}
          onClick={toggle}
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingTop: 6,
            paddingBottom: 6,
            paddingLeft: 12,
            paddingRight: 12,
            cursor: 'pointer',
            hover: { backgroundColor: colors.raised },
          }}
        >
          <Icon name={expanded ? 'collapse' : 'expand'} size={12} color={colors.muted} />
          <Icon name={nativeToolIcon(toolCall.name)} size={12} color={colors.muted} />
          <text
            style={{
              color: colors.text,
              fontFamily: NATIVE_MONO_FONT,
              fontSize: 12,
              fontWeight: 500,
              flexShrink: 0,
            }}
          >
            {nativeToolLabel(toolCall.name)}
          </text>
          <text
            style={{
              color: colors.muted,
              fontFamily: NATIVE_MONO_FONT,
              fontSize: 12,
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              lineClamp: 1,
            }}
          >
            {summary ?? ''}
          </text>
          {running ? (
            <text style={{ color: colors.muted, fontSize: 10, flexShrink: 0 }}>running</text>
          ) : null}
        </div>
        {expanded ? (
          <ToolCallOutput
            onLoadFullOutput={onLoadFullOutput}
            richContent={richContent}
            toolCall={toolCall}
          />
        ) : null}
      </div>
    </ConversationRow>
  );
});

/** The expanded body of a tool call: its output (or its input while it runs), in pages. */
function ToolCallOutput({
  onLoadFullOutput,
  richContent,
  toolCall,
}: {
  onLoadFullOutput?: LoadFullToolOutput;
  richContent: boolean;
  toolCall: ToolCall;
}) {
  const colors = useNativeColors();
  const full = useFullToolOutput(toolCall, onLoadFullOutput);
  const content = toolOutputDisplayText(toolCall, full.output);
  const truncationNotice = full.output === undefined ? truncatedToolOutputNotice(toolCall) : null;
  const [requestedCharacters, setRequestedCharacters] = useState(TOOL_OUTPUT_COLLAPSED_CHARACTERS);
  const preview = createToolOutputPreview(content, requestedCharacters);
  const collapsed = requestedCharacters <= TOOL_OUTPUT_COLLAPSED_CHARACTERS;
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 6,
        paddingBottom: 8,
        borderTopWidth: 1,
        borderColor: colors.border,
      }}
    >
      {richContent ? (
        <code
          code={preview.content}
          language="json"
          style={collapsed ? { lineClamp: TOOL_OUTPUT_COLLAPSED_LINES } : undefined}
        />
      ) : (
        <text
          style={{
            color: colors.text,
            fontFamily: NATIVE_MONO_FONT,
            fontSize: 12,
            lineClamp: collapsed ? TOOL_OUTPUT_COLLAPSED_LINES : undefined,
          }}
        >
          {preview.content}
        </text>
      )}
      {preview.remainingCharacters > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <text style={{ color: colors.muted, fontSize: 11 }}>
            {`${preview.remainingCharacters.toLocaleString()} characters hidden`}
          </text>
          <NativeButton
            testId={`tool-output-more-${toolCall.id}`}
            variant="ghost"
            size="small"
            onPress={() =>
              setRequestedCharacters((current) =>
                nextToolOutputPreviewLength(current, content.length),
              )
            }
          >
            <text>Show more</text>
          </NativeButton>
        </div>
      ) : null}
      {preview.visibleCharacters > TOOL_OUTPUT_COLLAPSED_CHARACTERS ? (
        <NativeButton
          testId={`tool-output-collapse-${toolCall.id}`}
          variant="ghost"
          size="small"
          onPress={() => setRequestedCharacters(TOOL_OUTPUT_COLLAPSED_CHARACTERS)}
        >
          <text>Show less</text>
        </NativeButton>
      ) : null}
      {truncationNotice ? (
        <div
          testId={`tool-output-truncated-${toolCall.id}`}
          style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}
        >
          <text style={{ color: colors.muted, fontSize: 11 }}>
            {full.status === 'failed' ? 'Could not load the full output.' : truncationNotice}
          </text>
          {full.load ? (
            <NativeButton
              testId={`tool-output-load-full-${toolCall.id}`}
              variant="ghost"
              size="small"
              disabled={full.status === 'loading'}
              onPress={full.load}
            >
              <text>{full.status === 'loading' ? 'Loading full output…' : 'Show full output'}</text>
            </NativeButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface FullToolOutput {
  /** The whole output, once loaded for the output the call holds now. */
  output?: string;
  status: 'idle' | 'loading' | 'failed';
  /** Reads the whole output; absent when nothing can read it. */
  load?: () => void;
}

/**
 * The whole output of a truncated tool call, read on demand. A loaded output
 * is kept only while the stored head is the one it was read for.
 */
function useFullToolOutput(
  toolCall: ToolCall,
  onLoadFullOutput: LoadFullToolOutput | undefined,
): FullToolOutput {
  const [state, setState] = useState<{
    forHead: string | undefined;
    output?: string;
    status: FullToolOutput['status'];
  }>({ forHead: undefined, status: 'idle' });
  const head = toolCall.output;
  const toolCallId = toolCall.id;
  const load = useCallback(() => {
    if (!onLoadFullOutput) return;
    setState({ forHead: head, status: 'loading' });
    onLoadFullOutput(toolCallId).then(
      (output) =>
        setState(
          output === null
            ? { forHead: head, status: 'failed' }
            : { forHead: head, output, status: 'idle' },
        ),
      () => setState({ forHead: head, status: 'failed' }),
    );
  }, [head, onLoadFullOutput, toolCallId]);
  const current = state.forHead === head ? state : null;
  return {
    output: current?.output,
    status: current?.status ?? 'idle',
    load: onLoadFullOutput ? load : undefined,
  };
}

interface MessageRowProps {
  message: ThreadWorkspaceData['messagesById'][string] | undefined;
  messageId: string;
  richContent: boolean;
}

export const NATIVE_DIFF_INITIAL_MAX_LINES = 120;

export function ExpandableNativeDiff({
  patch,
  testId,
}: {
  patch: string;
  testId?: string;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const showAllLines = useCallback(() => setExpanded(true), []);
  return (
    <diff
      testId={testId}
      patch={patch}
      wordDiff
      maxLines={expanded ? undefined : NATIVE_DIFF_INITIAL_MAX_LINES}
      onShowMore={expanded ? undefined : showAllLines}
    />
  );
}

export function areMessageRowsEqual(previous: MessageRowProps, next: MessageRowProps): boolean {
  return (
    previous.message === next.message &&
    previous.messageId === next.messageId &&
    previous.richContent === next.richContent
  );
}

type RowMessage = MessageRowProps['message'];

function hasTextContent(
  message: RowMessage,
): message is NonNullable<RowMessage> & { content: string } {
  return typeof message?.content === 'string';
}

/** Lines a user's message shows before "Show more" (the web's 48px). */
export const USER_MESSAGE_COLLAPSED_LINES = 2;
const USER_MESSAGE_COLLAPSED_CHARACTERS = 160;

/** Whether a user's message is longer than its collapsed two lines (estimated: no layout pass). */
export function userMessageOverflows(content: string): boolean {
  if (content.length > USER_MESSAGE_COLLAPSED_CHARACTERS) return true;
  // Two lines means one line break; more than one break is a third line.
  return (
    content.split('\n', USER_MESSAGE_COLLAPSED_LINES + 1).length > USER_MESSAGE_COLLAPSED_LINES
  );
}

/** "Show more" / "Show less" under a user's message, in the card's own ink. */
function UserMessageToggle({
  label,
  messageId,
  onPress,
}: {
  label: 'more' | 'less';
  messageId: string;
  onPress(): void;
}) {
  const colors = useNativeColors();
  return (
    <div
      testId={`message-content-toggle-${messageId}`}
      role="button"
      tabIndex={0}
      onClick={onPress}
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        marginTop: 2,
        cursor: 'pointer',
      }}
    >
      <Icon
        name={label === 'more' ? 'chevron-down' : 'chevron-up'}
        size={12}
        color={colors.inverseText}
      />
      <text style={{ color: colors.inverseText, fontSize: 11, fontWeight: 500 }}>
        {label === 'more' ? 'Show more' : 'Show less'}
      </text>
    </div>
  );
}

export const MessageRow = memo(function MessageRow({
  message,
  messageId,
  richContent,
}: MessageRowProps) {
  const colors = useNativeColors();
  const content = hasTextContent(message) ? message.content : '';
  const [requestedCharacters, setRequestedCharacters] = useState(
    MESSAGE_CONTENT_COLLAPSED_CHARACTERS,
  );
  // A user's message shows two lines until it is opened, as on the web.
  const [userExpanded, setUserExpanded] = useState(false);
  const preview = createMessageContentPreview(content, requestedCharacters);
  if (!hasTextContent(message)) {
    return (
      <ConversationRow>
        <StatusCard title="Unsupported message" detail={messageId} tone="danger" />
      </ConversationRow>
    );
  }
  // An assistant turn that only called tools has no text: it takes no height,
  // as on the web (its tool calls are their own rows).
  if (message.role !== 'user' && content.trim().length === 0 && !message.images?.length) {
    return (
      <ConversationRow
        testId={`message-${message.id}`}
        style={{ paddingTop: 0, paddingBottom: 0 }}
      />
    );
  }
  const renderRichAssistant = assistantMessageUsesRichPresentation(richContent, message.delivery);
  const diff = preview.remainingCharacters === 0 ? extractDiff(content) : null;
  const body = (
    <>
      {message.role === 'user' ? (
        <>
          <text
            style={{
              color: colors.inverseText,
              fontSize: 14,
              lineHeight: 22,
              lineClamp: userExpanded ? undefined : USER_MESSAGE_COLLAPSED_LINES,
            }}
          >
            {preview.content}
          </text>
          {userMessageOverflows(content) ? (
            <UserMessageToggle
              messageId={message.id}
              label={!userExpanded || preview.remainingCharacters > 0 ? 'more' : 'less'}
              onPress={() => {
                if (!userExpanded) setUserExpanded(true);
                else if (preview.remainingCharacters > 0)
                  setRequestedCharacters((current) =>
                    nextMessageContentPreviewLength(current, content.length),
                  );
                else {
                  setUserExpanded(false);
                  setRequestedCharacters(MESSAGE_CONTENT_COLLAPSED_CHARACTERS);
                }
              }}
            />
          ) : null}
        </>
      ) : (
        <>
          <AssistantMessage source={preview.content} rich={renderRichAssistant} />
          {preview.remainingCharacters > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <text style={{ color: colors.muted, fontSize: 11 }}>
                {`${preview.remainingCharacters.toLocaleString()} message characters hidden`}
              </text>
              <NativeButton
                testId={`message-content-more-${message.id}`}
                variant="ghost"
                size="small"
                onPress={() =>
                  setRequestedCharacters((current) =>
                    nextMessageContentPreviewLength(current, content.length),
                  )
                }
              >
                <text>Show more</text>
              </NativeButton>
            </div>
          ) : null}
          {preview.visibleCharacters > MESSAGE_CONTENT_COLLAPSED_CHARACTERS ? (
            <NativeButton
              testId={`message-content-collapse-${message.id}`}
              variant="ghost"
              size="small"
              onPress={() => setRequestedCharacters(MESSAGE_CONTENT_COLLAPSED_CHARACTERS)}
            >
              <text>Show less</text>
            </NativeButton>
          ) : null}
        </>
      )}
      {renderRichAssistant && diff ? (
        <ExpandableNativeDiff testId={`message-diff-${message.id}`} patch={diff} />
      ) : null}
      {message.images?.length ? (
        <text style={{ color: colors.warning }}>Attachments: {message.images.length}</text>
      ) : null}
    </>
  );
  return (
    <ConversationRow testId={`message-${message.id}`}>
      {message.role === 'user' ? <UserMessageCard>{body}</UserMessageCard> : body}
    </ConversationRow>
  );
}, areMessageRowsEqual);
