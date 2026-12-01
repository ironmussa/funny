/**
 * The unconfirmed thread a grid cell shows from the moment the user sends a new
 * thread (openspec `optimistic-thread-create`): built from the compose form
 * under the id the client chose, so the column never re-mounts when the
 * server's thread arrives.
 */
import type {
  AgentModel,
  AgentProvider,
  ImageAttachment,
  PermissionMode,
  Thread,
  ThreadMode,
  ThreadRuntime,
} from '@funny/shared';
import { stripReferencedContents, addReferencedEntries } from '@funny/shared/attachments';

import { OPTIMISTIC_MESSAGE_ID_PREFIX } from './thread-store-messages';
import type { ThreadWithMessages } from './thread-types';

export interface OptimisticThreadSeed {
  id: string;
  /** Null for a scratch thread. */
  projectId: string | null;
  userId: string;
  title: string;
  prompt: string;
  mode: ThreadMode;
  runtime?: ThreadRuntime;
  provider: AgentProvider;
  model: AgentModel;
  permissionMode: PermissionMode;
  effort?: string;
  baseBranch?: string;
  images?: ImageAttachment[];
  fileReferences?: { path: string; type?: 'file' | 'folder' }[];
}

/** The row the lists show while the create is in flight. */
export function optimisticThreadRow(seed: OptimisticThreadSeed, now: string): Thread {
  return {
    id: seed.id,
    projectId: seed.projectId ?? '',
    isScratch: seed.projectId === null,
    userId: seed.userId,
    title: seed.title,
    mode: seed.mode,
    status: 'pending',
    stage: 'in_progress',
    provider: seed.provider,
    permissionMode: seed.permissionMode,
    model: seed.model,
    baseBranch: seed.baseBranch,
    initialPrompt: seed.prompt,
    cost: 0,
    source: 'web',
    runtime: seed.runtime ?? 'local',
    createdAt: now,
    updatedAt: now,
  };
}

/** The payload the column renders: the row plus the user's message. */
export function optimisticThreadPayload(
  seed: OptimisticThreadSeed,
  now: string,
): ThreadWithMessages {
  const content = stripReferencedContents(
    addReferencedEntries(
      seed.prompt,
      (seed.fileReferences ?? []).map((ref) => ({ type: ref.type ?? 'file', path: ref.path })),
    ),
  );
  const message = {
    id: `${OPTIMISTIC_MESSAGE_ID_PREFIX}${seed.id}`,
    threadId: seed.id,
    role: 'user' as const,
    content,
    images: seed.images,
    timestamp: now,
    model: seed.model,
    permissionMode: seed.permissionMode,
  };
  return {
    ...optimisticThreadRow(seed, now),
    messages: [message],
    lastUserMessage: message,
    totalMessages: 1,
    windowStart: 0,
    hasMore: false,
    optimistic: true,
  };
}
