/**
 * Secret requests (openspec agent-secret-requests): an agent asks its
 * thread's owner for a credential, and the owner answers on a private card.
 * Inputs of the `secretRequests` tRPC procedures and the card's view. A value
 * goes in through `answer` and no answer here carries one.
 */

import { z } from 'zod';

import { secretValue } from './project-secrets.js';

export const SECRET_REQUEST_DELIVERIES = ['secret', 'file'] as const;
export type SecretRequestDelivery = (typeof SECRET_REQUEST_DELIVERIES)[number];

/**
 * The stored `delivery` of a request to DELETE a project secret
 * (`funny_delete_secret`). It asks for no value: the owner approves or declines.
 * Not one of the deliveries an agent may name when it asks for a secret.
 */
export const SECRET_DELETION = 'delete';

export const SECRET_REQUEST_STATES = [
  'pending',
  'saved',
  'delivered',
  'removed',
  'declined',
  'expired',
  'cancelled',
] as const;
export type SecretRequestState = (typeof SECRET_REQUEST_STATES)[number];

/** A pending request expires after this long. */
export const SECRET_REQUEST_TTL_MS = 30 * 60 * 1000;
/** A `file` answer's file is removed after this long. */
export const SECRET_FILE_TTL_MS = 24 * 60 * 60 * 1000;
/** Pending requests one thread may have at once. */
export const SECRET_REQUEST_MAX_PENDING_PER_THREAD = 10;
/** Requests one user's threads may make in an hour. */
export const SECRET_REQUEST_MAX_PER_HOUR = 20;
/** Longest reason an agent gives, in characters (it becomes the secret's description). */
export const SECRET_REQUEST_REASON_MAX_LENGTH = 300;

const threadId = z.string().min(1);
const requestId = z.string().min(1);

/** `id` is the thread's: the procedure authorizes the thread first. */
export const getSecretRequestInput = z.object({ id: threadId, requestId }).strict();

export const answerSecretRequestInput = z
  .object({
    id: threadId,
    requestId,
    value: secretValue,
    /** `secret` delivery: save it as a shared secret (needs `manage`) instead of a personal one. */
    shared: z.boolean().optional(),
    /** `secret` delivery in a sandbox thread: the secret's sandbox availability. */
    allowInSandbox: z.boolean().optional(),
  })
  .strict();

export type AnswerSecretRequestInput = z.input<typeof answerSecretRequestInput>;

export const declineSecretRequestInput = z.object({ id: threadId, requestId }).strict();

/** The owner approves deleting the secret the request names. */
export const approveSecretDeletionInput = z.object({ id: threadId, requestId }).strict();

/** A request as its card shows it: never a value. */
export interface SecretRequestView {
  id: string;
  threadId: string;
  name: string;
  reason: string;
  delivery: SecretRequestDelivery | typeof SECRET_DELETION;
  state: SecretRequestState;
  expiresAt: string;
  createdAt: string;
  answeredAt: string | null;
  /** A deletion of the project's shared secret, or an answer saved as one. */
  shared: boolean;
  /** The viewer is the thread's owner: only they may answer. */
  canAnswer: boolean;
  /** The viewer may save the answer as a shared secret (`manage` on the project). */
  canShare: boolean;
  /** The thread runs in a sandbox: the card offers the secret's sandbox availability. */
  sandbox: boolean;
  /** The owner already has a personal secret with this name: saving replaces it. */
  replacesPersonal: boolean;
}
