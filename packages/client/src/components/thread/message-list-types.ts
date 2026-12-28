import type { ThreadEvent } from '@funny/shared';
import type { Ref, RefObject } from 'react';

import type { SessionChanges } from '@/lib/session-changes-from-events';
import type { CompactionEvent } from '@/stores/thread-store';

export interface MessageListHandle {
  expandToItem: (id: string) => void;
  hasHiddenItems: () => boolean;
  captureScrollAnchor: () => void;
  restoreScrollAnchor: (anchor?: MessageListScrollAnchor) => boolean;
  captureVisibleAnchor: () => MessageListScrollAnchor | null;
}

export interface MessageListScrollAnchor {
  key: string;
  offsetFromViewportTop: number;
}

export interface MessageListProps {
  ref?: Ref<MessageListHandle>;
  messages: any[];
  /** Most-recent user message, returned even when it falls outside the loaded window. */
  lastUserMessage?: any;
  leadingUserMessage?: any;
  threadEvents?: ThreadEvent[];
  compactionEvents?: CompactionEvent[];
  threadId: string;
  threadStatus?: string;
  knownIds: Set<string>;
  snapshotMap: Map<string, number>;
  onSend: (prompt: string, opts: { model: string; mode: string; effort?: string }) => void;
  onOpenLightbox: (images: { src: string; alt: string }[], index: number) => void;
  onToolRespond?: (toolCallId: string, answer: string, toolName: string) => void;
  onFork?: (messageId: string) => void;
  onRewind?: (messageId: string) => void;
  onForkAndRewind?: (messageId: string) => void;
  forkingMessageId?: string | null;
  rewindDisabled?: boolean;
  rewindDisabledReason?: string;
  scrollRef: RefObject<HTMLElement | null>;
  /** Per-session changed files, keyed by the session's user-message id.
   *  Each entry renders a changed-files summary where its snapshot was taken. */
  sessionChanges?: Map<string, SessionChanges>;
  /** What was written while the user was away, oldest first: the "New" line goes before it. */
  unseenIds?: readonly string[];
  /** Whether the agent is running (disables the latest session's revert). */
  changeSummaryRunning?: boolean;
}
