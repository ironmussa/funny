/**
 * The field schemas the data operation inputs are built from. A request is
 * what the server builds from a protobuf value, so each schema says how a
 * proto3 field arrives:
 *
 * - {@link id}: a string the operation cannot work without (the row a write
 *   targets, the thread a command runs for). proto3 drops an empty string, so
 *   an absent or empty one is refused.
 * - {@link text}: any other non-`optional` proto string. proto3 drops it when
 *   empty, so an absent one reads as `''`.
 * - {@link optionalText}: an `optional` proto string, absent when not sent.
 * - {@link struct}: a decoded `google.protobuf.Struct`: a JSON record whose fields this
 *   catalog does not describe yet (a row the server stores as the runner sent it, a patch
 *   the handler filters). The check is that it is a record of JSON values.
 * - {@link principal}: the user id the server takes from the authenticated
 *   runner (`null` for a runner without an owner).
 */

import { z } from 'zod';

import { SEARCH_QUERY_MAX_LENGTH } from '../contracts/threads.js';

export const id = z.string().min(1);
export const text = z.string().default('');
export const optionalText = z.string().optional();
/** A text the server compares with stored messages (`SEARCH_QUERY_MAX_LENGTH`). */
export const optionalSearchText = z.string().max(SEARCH_QUERY_MAX_LENGTH).optional();
export const optionalCount = z.number().int().nonnegative().optional();
export const struct = z.record(z.string(), z.json());
export const principal = z.string().nullable();

/** An operation whose request has no field. */
export const noFields = z.object({});
/** An operation about one thread, which it cannot run without. */
export const threadCommand = z.object({ threadId: id });
/** A lookup by thread id: an empty id finds nothing. */
export const threadLookup = z.object({ threadId: text });
