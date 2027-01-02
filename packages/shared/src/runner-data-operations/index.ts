/**
 * The runner data operation catalog: every `data:x` operation a runner may ask
 * the server for, declared once. The runner's transport (name → protobuf field
 * and value, outbox), the server's transport (protobuf field → request,
 * idempotency, not-found lookups), the handler table and the project scope
 * rules all read these entries. To add an operation: add its message and oneof
 * case to `protocol/runner/v2/operations.proto`, its entry to a group file
 * here, and its handler on the server; anything missing does not compile.
 */

import type { z } from 'zod';

import type { JsonObject } from '../json.js';
import { ACTIVITY_OPERATIONS } from './activities.js';
import { ARTIFACT_OPERATIONS } from './artifacts.js';
import { AUTOMATION_OPERATIONS } from './automations.js';
import { CODE_TOUR_OPERATIONS } from './code-tours.js';
import type { OperationKind, OutputType } from './define.js';
import { FACTORY_OPERATIONS } from './factory.js';
import { ISSUE_OPERATIONS } from './issues.js';
import { MCP_CONNECTION_OPERATIONS } from './mcp-connections.js';
import { MESSAGE_OPERATIONS } from './messages.js';
import { MODEL_ROUTE_OPERATIONS } from './model-route.js';
import { PERMISSION_OPERATIONS } from './permissions.js';
import { PROFILE_OPERATIONS } from './profile.js';
import { PROJECT_OPERATIONS } from './projects.js';
import { QUEUE_OPERATIONS } from './queue.js';
import { SECRET_REQUEST_OPERATIONS } from './secret-requests.js';
import { THREAD_OPERATIONS } from './threads.js';
import { WATCHER_JOB_OPERATIONS } from './watchers-jobs.js';
import { normalizeProtobufObject, operationPayload, type DataRequestFields } from './wire.js';

export type {
  DataAck,
  DataOperation,
  DataRefusal,
  DataSandboxRule,
  DataScopeRule,
  OperationKind,
} from './define.js';
export { WATCHER_JOB_OPERATIONS };
export { decodeStruct, encodeStruct, type WireStruct } from './struct-codec.js';
export { type DataRequestFields, type DataRequestValue } from './wire.js';
export type { SecretFileValue } from './secret-requests.js';
export type { ArtifactLinkAnswersValue } from './artifacts.js';
export type { McpConnectionValue, McpRenewalValue, McpTokenValue } from './mcp-connections.js';
export type { CodeTourSummaryValue } from './code-tours.js';

export const DATA_OPERATIONS = [
  ...THREAD_OPERATIONS,
  ...MESSAGE_OPERATIONS,
  ...PERMISSION_OPERATIONS,
  ...PROJECT_OPERATIONS,
  ...QUEUE_OPERATIONS,
  ...PROFILE_OPERATIONS,
  ...WATCHER_JOB_OPERATIONS,
  ...ACTIVITY_OPERATIONS,
  ...FACTORY_OPERATIONS,
  ...ISSUE_OPERATIONS,
  ...AUTOMATION_OPERATIONS,
  ...SECRET_REQUEST_OPERATIONS,
  ...ARTIFACT_OPERATIONS,
  ...CODE_TOUR_OPERATIONS,
  ...MCP_CONNECTION_OPERATIONS,
  ...MODEL_ROUTE_OPERATIONS,
] as const;

/** Any entry of the catalog. */
export type AnyDataOperation = (typeof DATA_OPERATIONS)[number];
/** A `data:x` operation name. */
export type DataOperationName = AnyDataOperation['name'];
/** An `OperationsRequest` oneof case that has an entry. */
export type DataOperationKind = AnyDataOperation['kind'];
/** The entry of operation `Name`. */
export type DataOperationOf<Name extends DataOperationName> = Extract<
  AnyDataOperation,
  { name: Name }
>;
/** The names of the operations whose answer is a collection the server must filter. */
export type ListOperationName = Extract<AnyDataOperation, { scope: 'list' }>['name'];
/** The request of operation `Name` after its input check: its `type` and its checked fields. */
export type DataOperationInput<Name extends DataOperationName> = { type: Name } & z.output<
  DataOperationOf<Name>['input']
>;
/** What the handler of operation `Name` returns. */
export type DataOperationOutput<Name extends DataOperationName> =
  DataOperationOf<Name>['output'] extends OutputType<infer Output> ? Output : never;

/** The `data:x` request of an operation as the server builds it from the wire. */
export type DataRequest<Name extends DataOperationName = DataOperationName> = {
  type: Name;
} & DataRequestFields;

type Expect<Check extends true> = Check;
/** Every case of the `OperationsRequest.operation` oneof has an entry (a new proto field without one does not compile). */
export type EveryProtoCaseIsDeclared = Expect<
  [Exclude<OperationKind, DataOperationKind>] extends [never] ? true : false
>;

function indexBy(key: 'name' | 'kind'): ReadonlyMap<string, AnyDataOperation> {
  const index = new Map<string, AnyDataOperation>();
  for (const operation of DATA_OPERATIONS) {
    if (index.has(operation[key])) {
      throw new Error(`Duplicate runner data operation ${key}: ${operation[key]}`);
    }
    index.set(operation[key], operation);
  }
  return index;
}

// Maps, so a prototype name (`toString`, `constructor`) is never an operation.
const BY_NAME = indexBy('name');
const BY_KIND = indexBy('kind');

/** The entry named `name`, if it is an operation. */
export function dataOperationNamed(name: string): AnyDataOperation | undefined {
  return BY_NAME.get(name);
}

/** The entry that travels in the `OperationsRequest` field `kind`, if any does. */
export function dataOperationOfKind(kind: string): AnyDataOperation | undefined {
  return BY_KIND.get(kind);
}

export function isDataOperationName(name: string): name is DataOperationName {
  return BY_NAME.has(name);
}

/** A runner.v2 operation: the `OperationsRequest` field name and its value. */
export interface WireOperation {
  kind: DataOperationKind;
  value: JsonObject;
}

/**
 * What a runner sends for a caller's `body`: the body as protobuf JSON, mapped
 * by the operation's entry, with the fields it left `undefined` dropped.
 */
export function toWireOperation<Body extends object>(
  name: DataOperationName,
  body: Body,
): WireOperation {
  // SAFETY: `name` is a catalog name, so its entry is in the index.
  const operation = BY_NAME.get(name) as AnyDataOperation;
  const input = normalizeProtobufObject(body);
  return {
    kind: operation.kind,
    value: wireValueOf(operation.kind, operation.toWire(input, operationPayload(input))),
  };
}

/**
 * `value` as the field `kind` carries it: protobuf JSON (a field that is not
 * JSON is dropped), limited to the fields the operation's entry names. The
 * runner applies it to every value it sends, a replayed outbox row included.
 */
export function wireValueOf<Value extends object>(kind: string, value: Value): JsonObject {
  const normalized = normalizeProtobufObject(value);
  const wireFields = BY_KIND.get(kind)?.wireFields;
  return wireFields ? normalizeProtobufObject(wireFields(normalized)) : normalized;
}

/**
 * The `data:x` request the server's guards and handler read for a decoded
 * protobuf `value`. `principalUserId` is the authenticated runner's user: a
 * request never takes a user id from the value.
 */
export function toDataRequest(
  operation: AnyDataOperation,
  value: JsonObject,
  principalUserId: string | null,
): DataRequest {
  return { type: operation.name, ...operation.fromWire(value, principalUserId) };
}

/** The checked request of any operation: its `type` with the fields its input schema returned. */
export type CheckedDataRequest = {
  [Name in DataOperationName]: DataOperationInput<Name>;
}[DataOperationName];

/**
 * A request checked against its operation's input schema, or where it does not
 * match: `issues` are field paths with the kind of mismatch, never a value (a
 * request can carry message content or a secret).
 */
export type DataRequestCheck =
  | { ok: true; request: CheckedDataRequest }
  | { ok: false; issues: readonly string[] };

/**
 * The request the server's guards and handler read for a decoded protobuf
 * `value`, checked against the shape the operation declares. Fields the
 * schema does not name are dropped, and a non-`optional` string that proto3
 * left out reads as `''`.
 */
export function checkDataRequest(
  operation: AnyDataOperation,
  value: JsonObject,
  principalUserId: string | null,
): DataRequestCheck {
  const checked = operation.input.safeParse(operation.fromWire(value, principalUserId));
  if (!checked.success) {
    return {
      ok: false,
      issues: checked.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
    };
  }
  // SAFETY: `checked.data` is what `operation.input` returned, and `type` is that
  // same operation's name, which is `DataOperationInput` of that name.
  return { ok: true, request: { type: operation.name, ...checked.data } as CheckedDataRequest };
}
