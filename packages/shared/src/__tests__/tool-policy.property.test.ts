import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  parseStoredToolPolicy,
  storedToolPolicyId,
  TOOL_POLICY_IDS,
  type StoredToolPolicy,
} from '../tool-policy.js';

const storedToolPolicyArb: fc.Arbitrary<StoredToolPolicy> = fc.record({
  id: fc.constantFrom(...TOOL_POLICY_IDS),
  allowedTools: fc.array(fc.string({ maxLength: 32 }), { maxLength: 10 }),
  disallowedTools: fc.array(fc.string({ maxLength: 32 }), { maxLength: 10 }),
});

describe('tool-policy properties', () => {
  test('round-trips any valid StoredToolPolicy through JSON serialization', () => {
    fc.assert(
      fc.property(storedToolPolicyArb, (policy) => {
        const raw = JSON.stringify(policy);
        expect(parseStoredToolPolicy(raw)).toEqual(policy);
        expect(storedToolPolicyId(raw)).toBe(policy.id);
      }),
    );
  });

  test('never throws on arbitrary strings and always yields null or a valid policy', () => {
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), (raw) => {
        const parsed = parseStoredToolPolicy(raw);
        if (parsed !== null) {
          expect(TOOL_POLICY_IDS).toContain(parsed.id);
          expect(Array.isArray(parsed.allowedTools)).toBe(true);
          expect(Array.isArray(parsed.disallowedTools)).toBe(true);
        }
        expect(TOOL_POLICY_IDS).toContain(storedToolPolicyId(raw));
      }),
    );
  });
});
