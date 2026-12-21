/**
 * The shape of a runner → server data message executor, shared by
 * `data-message-handlers.ts` and its sibling handler modules.
 */

import type {
  DataOperationInput,
  DataOperationName,
  DataOperationOutput,
} from '@funny/shared/runner-data-operations';

export interface DataMessageContext<Name extends DataOperationName = DataOperationName> {
  runnerId: string;
  /** DB-recorded owner of the runner (already validated by the ownership guard). */
  runnerUserId: string | null;
  /**
   * The user every user-scoped handler acts as: the runner's owner, NEVER a
   * payload-supplied userId. The ownership guard refuses every non-neutral
   * request from a runner without an owner, so this is only '' for the
   * user-neutral types (a missing data.userId used to widen list_projects to
   * every tenant — audit C4).
   */
  ownerId: string;
  /**
   * Whether the runner session that sent the request is still its active one:
   * a write whose meaning lives in that session (a permission request's
   * continuation) checks it right before and after it commits.
   */
  sessionCurrent: () => boolean;
  /**
   * The request: the operation's `type` and the fields its input schema
   * returned. The gRPC operations handler checks every request before the
   * guards and the handler see it (`checkDataRequest`).
   */
  input: DataOperationInput<Name>;
}

/** The executor of operation `Name`: it answers what the operation's catalog entry declares. */
export type DataOperationHandler<Name extends DataOperationName> = (
  ctx: DataMessageContext<Name>,
) => Promise<DataOperationOutput<Name>>;

/**
 * One executor per operation of the runner data operation catalog, and none
 * for anything else: an operation without a handler, or a handler for a name
 * that is not an operation, does not compile.
 */
export type DataOperationHandlers = {
  readonly [Name in DataOperationName]: DataOperationHandler<Name>;
};
