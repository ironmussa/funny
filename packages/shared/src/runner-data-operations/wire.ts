/**
 * What every data operation mapper shares: the protobuf JSON normalization the
 * runner applies to a caller's body and to the value it sends, and the common
 * shapes of the two directions of a mapping.
 */

import { isJsonObject, type JsonFields, type JsonObject, type JsonValue } from '../json.js';
import { decodeStruct } from './struct-codec.js';
import { isBigInt, isBoolean, isNumber, isObject, isString } from './value-guards.js';

function normalizeProtobufString(value: string): string {
  let normalized = '';
  let unchangedStart = 0;
  let changed = false;

  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
        index += 1;
        continue;
      }
    } else if (codeUnit < 0xdc00 || codeUnit > 0xdfff) {
      continue;
    }

    normalized += `${value.slice(unchangedStart, index)}�`;
    unchangedStart = index + 1;
    changed = true;
  }

  return changed ? normalized + value.slice(unchangedStart) : value;
}

/**
 * Parses a JS value into protobuf JSON: dates become ISO strings, bigints
 * decimal strings, non-finite numbers `null`, lone surrogates U+FFFD, and
 * `undefined` (or any other non-JSON value) is dropped.
 */
function normalizeProtobufJson<Value>(value: Value): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || isBoolean(value)) return value;
  if (isString(value)) return normalizeProtobufString(value);
  if (isNumber(value)) return Number.isFinite(value) ? value : null;
  if (isBigInt(value)) return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => normalizeProtobufJson(item) ?? null);
  if (isObject(value)) return normalizeProtobufObject(value);
  return undefined;
}

/** {@link normalizeProtobufJson} for an object: its fields that are not JSON are dropped. */
export function normalizeProtobufObject<Value extends object>(value: Value): JsonObject {
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      const json = normalizeProtobufJson(item);
      return json === undefined ? [] : [[key, json] as const];
    }),
  );
}

/** Most `data:*` bodies carry their fields under `payload`; the rest carry them inline. */
export function operationPayload(input: JsonObject): JsonObject {
  const payload = input.payload;
  if (payload === undefined || payload === null) return input;
  return isJsonObject(payload) ? payload : {};
}

// ── Runner → wire ───────────────────────────────────────────────

/**
 * Builds the protobuf value of an operation from a caller's normalized body
 * (`input`) and its payload ({@link operationPayload}). A field left
 * `undefined` is not sent.
 */
export type ToWire = (input: JsonObject, payload: JsonObject) => JsonFields;

/** Limits a protobuf value to the fields its message has. A field left `undefined` is not sent. */
export type WireFields = (value: JsonObject) => JsonFields;

export const sendInput: ToWire = (input) => input;
export const sendPayload: ToWire = (_input, payload) => payload;
export const sendNothing: ToWire = () => ({});
export const sendInputThreadId: ToWire = (input) => ({ threadId: input.threadId });
export const sendInputProjectId: ToWire = (input) => ({ projectId: input.projectId });
export const sendPayloadThreadId: ToWire = (_input, payload) => ({ threadId: payload.threadId });

// ── Wire → server request ───────────────────────────────────────

/** A field of a data request: decoded JSON, or `undefined` for an absent optional field. */
export type DataRequestValue =
  | JsonValue
  | undefined
  | DataRequestValue[]
  | { [key: string]: DataRequestValue };

/** The fields of a `data:x` request, without its `type`. */
export interface DataRequestFields {
  [field: string]: DataRequestValue;
}

/**
 * Builds the fields of the `data:x` request the server's guards and handler
 * read, from the value proto-loader decoded. `principalUserId` is the user of
 * the authenticated runner: the only source of a user id in a request, never
 * the value.
 */
export type FromWire = (value: JsonObject, principalUserId: string | null) => DataRequestFields;

export const readNothing: FromWire = () => ({});
export const readThreadId: FromWire = (value) => ({ threadId: value.threadId });
export const readProjectId: FromWire = (value) => ({ projectId: value.projectId });
export const readInline: FromWire = (value) => ({ ...value });
export const readAsPayload: FromWire = (value) => ({ payload: value });
export const readAsThreadPayload: FromWire = (value) => ({
  threadId: value.threadId,
  payload: value,
});
export const readPrincipal: FromWire = (_value, principalUserId) => ({ userId: principalUserId });
export const readPrincipalPayload: FromWire = (_value, principalUserId) => ({
  payload: { userId: principalUserId },
});
export const readRulePayload: FromWire = (value, principalUserId) => ({
  payload: { ...value, userId: principalUserId },
});
export const readEmptyPayload: FromWire = () => ({ payload: {} });
export const readThreadIdPayload: FromWire = (value) => ({
  payload: { threadId: value.threadId },
});
export const readThreadRowPayload =
  (rowField: string): FromWire =>
  (value) => ({ payload: { threadId: value.threadId, row: decodeStruct(value[rowField]) } });
export const readIdPatchPayload =
  (idField: string): FromWire =>
  (value) => ({ payload: { id: value[idField], patch: decodeStruct(value.patch) } });
