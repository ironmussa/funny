import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { isJsonObject, type JsonObject, type JsonValue } from '../../json.js';
import {
  decodeStruct,
  encodeStruct,
  type WireStruct,
  type WireStructValue,
} from '../struct-codec.js';

/**
 * Mirrors `@grpc/proto-loader` with `oneofs: true`, which attaches a `kind`
 * discriminator to every `google.protobuf.Value` on the decoded wire object.
 */
function toProtoLoaderValue(value: WireStructValue): JsonObject {
  if ('nullValue' in value) return { kind: 'nullValue', nullValue: value.nullValue };
  if ('numberValue' in value) return { kind: 'numberValue', numberValue: value.numberValue };
  if ('stringValue' in value) return { kind: 'stringValue', stringValue: value.stringValue };
  if ('boolValue' in value) return { kind: 'boolValue', boolValue: value.boolValue };
  if ('listValue' in value) {
    return {
      kind: 'listValue',
      listValue: { values: value.listValue.values.map(toProtoLoaderValue) },
    };
  }
  return {
    kind: 'structValue',
    structValue: toProtoLoaderStruct(value.structValue),
  };
}

function toProtoLoaderStruct(struct: WireStruct): JsonObject {
  return {
    fields: Object.fromEntries(
      Object.entries(struct.fields).map(([key, value]) => [key, toProtoLoaderValue(value)]),
    ),
  };
}

/** Safe object keys (excluding `__proto__` which `Object.fromEntries` handles specially). */
const safeKeyArb = fc.string({ maxLength: 24 }).filter((key) => key !== '__proto__');

/** Finite JSON numbers without `-0` (since JSON/protobuf do not distinguish `-0` from `0`). */
const jsonNumberArb = fc
  .double({ noNaN: true, noDefaultInfinity: true })
  .map((n) => (Object.is(n, -0) ? 0 : n));

const jsonValueArb: fc.Arbitrary<JsonValue> = fc.letrec((tie) => ({
  value: fc.oneof(
    { maxDepth: 3, depthSize: 'small' },
    fc.constant(null),
    fc.boolean(),
    jsonNumberArb,
    fc.string({ maxLength: 40 }),
    fc.array(tie('value') as fc.Arbitrary<JsonValue>, { maxLength: 5 }),
    fc.dictionary(safeKeyArb, tie('value') as fc.Arbitrary<JsonValue>, { maxKeys: 5 }),
  ),
})).value;

const jsonObjectArb: fc.Arbitrary<JsonObject> = fc.dictionary(safeKeyArb, jsonValueArb, {
  maxKeys: 6,
});

describe('struct-codec properties', () => {
  test('round-trips arbitrary JSON objects through encodeStruct -> proto-loader -> decodeStruct', () => {
    fc.assert(
      fc.property(jsonObjectArb, (obj) => {
        const wire = encodeStruct(obj);
        const decoded = decodeStruct(toProtoLoaderStruct(wire));
        expect(decoded).toEqual(obj);
      }),
    );
  });

  test('decodeStruct never throws on arbitrary JsonValue inputs and always returns an object', () => {
    fc.assert(
      fc.property(fc.option(jsonValueArb, { nil: undefined }), (input) => {
        const result = decodeStruct(input);
        expect(isJsonObject(result)).toBe(true);
      }),
    );
  });

  test('encodeStruct encodes undefined fields as nullValue and round-trips them as null', () => {
    const recordWithUndefinedArb: fc.Arbitrary<Record<string, JsonValue | undefined>> =
      fc.dictionary(safeKeyArb, fc.oneof(jsonValueArb, fc.constant(undefined)), { maxKeys: 6 });

    fc.assert(
      fc.property(recordWithUndefinedArb, (record) => {
        const decoded = decodeStruct(toProtoLoaderStruct(encodeStruct(record)));
        const expected: JsonObject = Object.fromEntries(
          Object.entries(record).map(([k, v]) => [k, v === undefined ? null : v]),
        );
        expect(decoded).toEqual(expected);
      }),
    );
  });
});
