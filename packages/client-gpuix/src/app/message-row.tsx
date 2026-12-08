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
const NATIVE_MONO_FONT = MONO_FONT_BY_PLATFORM.get(process.platform) ?? 'DejaVu Sans Mono';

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
  const paged = usePagedPreview(
    content,
    TOOL_OUTPUT_COLLAPSED_CHARACTERS,
    createToolOutputPreview,
    nextToolOutputPreviewLength,
  );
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
      <ToolOutputText
        collapsed={paged.collapsed}
        content={paged.preview.content}
        richContent={richContent}
      />
      <PreviewPagingControls
        collapsedCharacters={TOOL_OUTPUT_COLLAPSED_CHARACTERS}
        hiddenLabel="characters hidden"
        lessTestId={`tool-output-collapse-${toolCall.id}`}
        moreTestId={`tool-output-more-${toolCall.id}`}
        paged={paged}
      />
      <ToolOutputTruncationNotice full={full} toolCall={toolCall} />
    </div>
  );
}

/** The shown part of a tool call's output: highlighted JSON, or plain monospace text. */
function ToolOutputText({
  collapsed,
  content,
  richContent,
}: {
  collapsed: boolean;
  content: string;
  richContent: boolean;
}) {
  const colors = useNativeColors();
  const lineClamp = collapsed ? TOOL_OUTPUT_COLLAPSED_LINES : undefined;
  if (richContent) {
    return <code code={content} language="json" style={collapsed ? { lineClamp } : undefined} />;
  }
  return (
    <text style={{ color: colors.text, fontFamily: NATIVE_MONO_FONT, fontSize: 12, lineClamp }}>
      {content}
    </text>
  );
}

/** Says the stored output is cut short, and offers to read the whole of it. */
function ToolOutputTruncationNotice({
  full,
  toolCall,
}: {
  full: FullToolOutput;
  toolCall: ToolCall;
}) {
  const colors = useNativeColors();
  const notice = full.output === undefined ? truncatedToolOutputNotice(toolCall) : null;
  if (!notice) return null;
  const loading = full.status === 'loading';
  return (
    <div
      testId={`tool-output-truncated-${toolCall.id}`}
      style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}
    >
      <text style={{ color: colors.muted, fontSize: 11 }}>
        {full.status === 'failed' ? 'Could not load the full output.' : notice}
      </text>
      {full.load ? (
        <NativeButton
          testId={`tool-output-load-full-${toolCall.id}`}
          variant="ghost"
          size="small"
          disabled={loading}
          onPress={full.load}
        >
          <text>{loading ? 'Loading full output…' : 'Show full output'}</text>
        </NativeButton>
      ) : null}
    </div>
  );
}

interface ContentPreview {
  content: string;
  remainingCharacters: number;
  visibleCharacters: number;
}

interface PagedPreview {
  preview: ContentPreview;
  /** Whether no more than the first page is asked for. */
  collapsed: boolean;
  showMore(): void;
  showLess(): void;
}

/** A long text shown a page at a time: "Show more" asks for the next, "Show less" for the first. */
function usePagedPreview(
  content: string,
  collapsedCharacters: number,
  createPreview: (content: string, requestedCharacters: number) => ContentPreview,
  nextLength: (current: number, total: number) => number,
): PagedPreview {
  const [requestedCharacters, setRequestedCharacters] = useState(collapsedCharacters);
  return {
    preview: createPreview(content, requestedCharacters),
    collapsed: requestedCharacters <= collapsedCharacters,
    showMore: () => setRequestedCharacters((current) => nextLength(current, content.length)),
    showLess: () => setRequestedCharacters(collapsedCharacters),
  };
}

/** "N … hidden · Show more" while text is left, and "Show less" once past the first page. */
function PreviewPagingControls({
  collapsedCharacters,
  hiddenLabel,
  lessTestId,
  moreTestId,
  paged,
}: {
  collapsedCharacters: number;
  hiddenLabel: string;
  lessTestId: string;
  moreTestId: string;
  paged: PagedPreview;
}) {
  const colors = useNativeColors();
  const { preview } = paged;
  return (
    <>
      {preview.remainingCharacters > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <text style={{ color: colors.muted, fontSize: 11 }}>
            {`${preview.remainingCharacters.toLocaleString()} ${hiddenLabel}`}
          </text>
          <NativeButton testId={moreTestId} variant="ghost" size="small" onPress={paged.showMore}>
            <text>Show more</text>
          </NativeButton>
        </div>
      ) : null}
      {preview.visibleCharacters > collapsedCharacters ? (
        <NativeButton testId={lessTestId} variant="ghost" size="small" onPress={paged.showLess}>
          <text>Show less</text>
        </NativeButton>
      ) : null}
    </>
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
const USER_MESSAGE_COLLAPSED_LINES = 2;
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

/** A user's message: two lines until it is opened, then a page at a time, as on the web. */
function UserMessageText({
  content,
  expanded,
  messageId,
  onExpandedChange,
  paged,
}: {
  content: string;
  expanded: boolean;
  messageId: string;
  onExpandedChange(expanded: boolean): void;
  paged: PagedPreview;
}) {
  const colors = useNativeColors();
  const { preview } = paged;
  const more = !expanded || preview.remainingCharacters > 0;
  const toggle = () => {
    if (!expanded) onExpandedChange(true);
    else if (preview.remainingCharacters > 0) paged.showMore();
    else {
      onExpandedChange(false);
      paged.showLess();
    }
  };
  return (
    <>
      <text
        style={{
          color: colors.inverseText,
          fontSize: 14,
          lineHeight: 22,
          lineClamp: expanded ? undefined : USER_MESSAGE_COLLAPSED_LINES,
        }}
      >
        {preview.content}
      </text>
      {userMessageOverflows(content) ? (
        <UserMessageToggle messageId={messageId} label={more ? 'more' : 'less'} onPress={toggle} />
      ) : null}
    </>
  );
}

/** An assistant's message, a page at a time. */
function AssistantMessageText({
  messageId,
  paged,
  rich,
}: {
  messageId: string;
  paged: PagedPreview;
  rich: boolean;
}) {
  return (
    <>
      <AssistantMessage source={paged.preview.content} rich={rich} />
      <PreviewPagingControls
        collapsedCharacters={MESSAGE_CONTENT_COLLAPSED_CHARACTERS}
        hiddenLabel="message characters hidden"
        lessTestId={`message-content-collapse-${messageId}`}
        moreTestId={`message-content-more-${messageId}`}
        paged={paged}
      />
    </>
  );
}

/** What follows a message's text: the diff it holds (rich and fully shown) and its attachment count. */
function MessageTrailer({
  content,
  fullyShown,
  imageCount,
  messageId,
  rich,
}: {
  content: string;
  fullyShown: boolean;
  imageCount: number | undefined;
  messageId: string;
  rich: boolean;
}) {
  const colors = useNativeColors();
  const diff = rich && fullyShown ? extractDiff(content) : null;
  return (
    <>
      {diff ? <ExpandableNativeDiff testId={`message-diff-${messageId}`} patch={diff} /> : null}
      {imageCount ? <text style={{ color: colors.warning }}>Attachments: {imageCount}</text> : null}
    </>
  );
}

/**
 * An assistant turn that only called tools has no text: it takes no height,
 * as on the web (its tool calls are their own rows).
 */
function isEmptyAssistantTurn(message: NonNullable<RowMessage> & { content: string }): boolean {
  return message.role !== 'user' && message.content.trim().length === 0 && !message.images?.length;
}

export const MessageRow = memo(function MessageRow({
  message,
  messageId,
  richContent,
}: MessageRowProps) {
  const content = hasTextContent(message) ? message.content : '';
  const paged = usePagedPreview(
    content,
    MESSAGE_CONTENT_COLLAPSED_CHARACTERS,
    createMessageContentPreview,
    nextMessageContentPreviewLength,
  );
  // A user's message shows two lines until it is opened, as on the web.
  const [userExpanded, setUserExpanded] = useState(false);
  if (!hasTextContent(message)) {
    return (
      <ConversationRow>
        <StatusCard title="Unsupported message" detail={messageId} tone="danger" />
      </ConversationRow>
    );
  }
  if (isEmptyAssistantTurn(message)) {
    return (
      <ConversationRow
        testId={`message-${message.id}`}
        style={{ paddingTop: 0, paddingBottom: 0 }}
      />
    );
  }
  const isUser = message.role === 'user';
  const renderRichAssistant = assistantMessageUsesRichPresentation(richContent, message.delivery);
  const body = (
    <>
      {isUser ? (
        <UserMessageText
          content={content}
          expanded={userExpanded}
          messageId={message.id}
          onExpandedChange={setUserExpanded}
          paged={paged}
        />
      ) : (
        <AssistantMessageText messageId={message.id} paged={paged} rich={renderRichAssistant} />
      )}
      <MessageTrailer
        content={content}
        fullyShown={paged.preview.remainingCharacters === 0}
        imageCount={message.images?.length}
        messageId={message.id}
        rich={renderRichAssistant}
      />
    </>
  );
  return (
    <ConversationRow testId={`message-${message.id}`}>
      {isUser ? <UserMessageCard>{body}</UserMessageCard> : body}
    </ConversationRow>
  );
}, areMessageRowsEqual);
