import type {
  PermissionApprovalCapability,
  PermissionDecision,
  PermissionRecoveryReason,
  PendingPermissionRequest,
  ThreadEvent,
  WaitingReason,
} from '@funny/shared';
import type { ReactNode, Ref, RefObject } from 'react';

import type { PromptSelection } from '@/hooks/prompt-input-types';
import type { AgentInitInfo, CompactionEvent } from '@/stores/thread-store';

export interface MessageStreamProps {
  ref?: Ref<MessageStreamHandle>;
  threadId: string;
  status: string;
  completedAt?: string | null;
  messages: any[];
  /** Most-recent user message, returned even when it falls outside the loaded window. */
  lastUserMessage?: any;
  leadingUserMessage?: any;
  threadEvents?: ThreadEvent[];
  compactionEvents?: CompactionEvent[];
  initInfo?: AgentInitInfo;
  resultInfo?: {
    status: 'completed' | 'failed';
    cost: number;
    duration: number;
    error?: string;
  };
  waitingReason?: WaitingReason;
  pendingPermission?: { toolName: string; toolInput?: string };
  pendingPermissionRequest?: PendingPermissionRequest;
  permissionApprovalCapability?: PermissionApprovalCapability;
  permissionRecoveryReason?: PermissionRecoveryReason;
  isExternal?: boolean;
  onSend: (
    prompt: string,
    opts: { provider?: string; model: string; mode: string; effort?: string },
  ) => void;
  onPermissionApproval?: (toolName: string, approved: boolean, alwaysAllow?: boolean) => void;
  onPermissionDecision?: (requestId: string, decision: PermissionDecision) => Promise<void> | void;
  onToolRespond?: (toolCallId: string, answer: string, toolName: string) => void;
  onFork?: (messageId: string) => void;
  onRewind?: (messageId: string) => void;
  onForkAndRewind?: (messageId: string) => void;
  forkingMessageId?: string | null;
  rewindDisabled?: boolean;
  rewindDisabledReason?: string;
  model?: string;
  permissionMode?: string;
  /** Live selection from the sibling PromptInput, preferred by Continue/Retry actions. */
  promptSelectionRef?: RefObject<PromptSelection | null>;
  sessionChanges?: Map<string, import('@/lib/session-changes-from-events').SessionChanges>;
  onSessionReverted?: () => void;
  pagination?: {
    hasMore: boolean;
    hasMoreAfter?: boolean;
    loadingMore: boolean;
    load: () => void;
    loadAfter?: () => void;
    jumpToLatest?: () => void;
    total?: number;
    windowStart?: number;
  };
  snapshotMap?: Map<string, number>;
  knownIds?: Set<string>;
  onOpenLightbox?: (images: { src: string; alt: string }[], index: number) => void;
  onVisibleMessageChange?: (id: string) => void;
  compact?: boolean;
  footer?: ReactNode;
  prefersReducedMotion?: boolean | null;
  className?: string;
}

export interface MessageStreamHandle {
  scrollToBottom: () => void;
  scrollViewport: HTMLDivElement | null;
  expandToItem: (id: string) => void;
  hasHiddenItems: () => boolean;
  captureScrollAnchor: () => void;
  restoreScrollAnchor: () => void;
}
