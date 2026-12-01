/**
 * A runner data operation, declared once: its `data:x` name, the
 * `OperationsRequest` field it travels in, who may send it, whether it is a
 * persistent mutation, the shape of its request and of its answer, and both
 * directions of its wire mapping.
 */

import type { z } from 'zod';

import type { OperationsRequest } from '../generated/runner-v2/runner/v2/operations_pb.js';
import type { ResponseRecord } from './struct-codec.js';
import type { FromWire, ToWire, WireFields } from './wire.js';

/**
 * The project scope a request is checked against (project-runner-binding):
 *
 * - `refs`: the request references threads/projects/messages/…; each one must
 *   resolve to a project the runner may access (projectless → general only).
 * - `projectless`: creates projectless state (local project, scratch); general
 *   runners only.
 * - `user`: user-level settings/credentials every runner of the user needs to
 *   behave identically (providers, profile, permission rules…). Still checked
 *   for any explicit project/thread reference.
 * - `list`: returns a collection; allowed, but the response is filtered down to
 *   accessible projects, so the server must declare a filter for it.
 */
export type DataScopeRule = 'refs' | 'projectless' | 'user' | 'list';

/**
 * Whether a sandbox runner may send the operation: `allowed` (its scope rule
 * decides, for its own thread), `only` (no other runner may), `never` (what
 * runs in a sandbox is readable and steerable by others).
 */
export type DataSandboxRule = 'allowed' | 'only' | 'never';

/** A case of the `OperationsRequest.operation` oneof. */
export type OperationKind = NonNullable<OperationsRequest['operation']['case']>;

/** Type-only marker of the answer an operation's handler returns. */
export interface OutputType<Output> {
  readonly output?: Output;
}

/** Declares the answer an operation's handler returns (a type, no value). */
export function returns<Output>(): OutputType<Output> {
  return {};
}

export interface DataOperation<
  Name extends string,
  Kind extends OperationKind,
  Scope extends DataScopeRule,
  Input extends z.ZodType,
  Output,
> {
  /** The name runner callers and the server's guards and handlers use. */
  readonly name: Name;
  /** The `OperationsRequest` oneof case the operation travels in. */
  readonly kind: Kind;
  readonly scope: Scope;
  readonly sandbox: DataSandboxRule;
  /** A persistent mutation needs an idempotency key and survives in the runner's outbox. */
  readonly persistent: boolean;
  /** Set when an empty lookup is answered as NOT_FOUND, and what the runner reads it as. */
  readonly notFound?: 'thread' | 'toolCall';
  /** The fields of the request the server's guards and handler read, without `type`. */
  readonly input: Input;
  readonly output: OutputType<Output>;
  readonly toWire: ToWire;
  /**
   * The fields the wire value is limited to, for an operation whose callers
   * pass more than the protobuf message has. Applied to every value sent, so a
   * row an older runner left in its outbox is replayed in today's shape too.
   */
  readonly wireFields?: WireFields;
  readonly fromWire: FromWire;
}

export function defineDataOperation<
  const Name extends `data:${string}`,
  const Kind extends OperationKind,
  const Scope extends DataScopeRule,
  Input extends z.ZodType,
  Output,
>(
  entry: DataOperation<Name, Kind, Scope, Input, Output>,
): DataOperation<Name, Kind, Scope, Input, Output> {
  return entry;
}

/** The answer of a handler that reports only whether it worked. */
export interface DataAck {
  type: 'data:ack';
  success: boolean;
  error?: string;
}

/** A refusal a handler answers with instead of its own response. */
export interface DataRefusal {
  type: 'data:ack';
  success: false;
  error: string;
}

/** A row of the server's database as a handler returns it; its fields are not described here. */
export type Row = object;

/**
 * The answer of an operation behind an agent tool: the `Fields` its service
 * decides (any record a `google.protobuf.Struct` can carry when the catalog
 * does not name them), or a refusal the agent reads.
 */
export type AgentToolAnswer<Type extends string, Fields extends object = ResponseRecord> =
  | ({ type: Type } & Fields)
  | { type: Type; error: string; message: string };
