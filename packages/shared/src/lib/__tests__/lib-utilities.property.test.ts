import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'crypto';

import * as fc from 'fast-check';

import type { JsonObject, JsonValue } from '../../json.js';
import { hasAnsi, stripAnsi } from '../ansi.js';
import { canonicalJson } from '../canonical-json.js';
import { createCrypto, type KeyringSource, type SerializedKeyring } from '../crypto.js';
import { median } from '../median.js';
import { pruneSlidingWindowHits, type SlidingWindowHits } from '../sliding-window-hits.js';

const safeKeyArb = fc.string({ maxLength: 20 }).filter((k) => k !== '__proto__');
const jsonNumberArb = fc
  .double({ noNaN: true, noDefaultInfinity: true })
  .map((n) => (Object.is(n, -0) ? 0 : n));

const jsonValueArb: fc.Arbitrary<JsonValue> = fc.letrec((tie) => ({
  value: fc.oneof(
    { maxDepth: 3, depthSize: 'small' },
    fc.constant(null),
    fc.boolean(),
    jsonNumberArb,
    fc.string({ maxLength: 32 }),
    fc.array(tie('value') as fc.Arbitrary<JsonValue>, { maxLength: 5 }),
    fc.dictionary(safeKeyArb, tie('value') as fc.Arbitrary<JsonValue>, { maxKeys: 5 }),
  ),
})).value;

function memoryKeyringSource(): KeyringSource {
  let stored: SerializedKeyring | null = {
    active: 'k1',
    keys: { k1: randomBytes(32).toString('hex') },
  };
  return {
    load: () => (stored ? { active: stored.active, keys: { ...stored.keys } } : null),
    save: (next) => {
      stored = { active: next.active, keys: { ...next.keys } };
      return true;
    },
  };
}

describe('canonicalJson properties', () => {
  test('is invariant to object key insertion order and round-trips via JSON.parse', () => {
    const entryArb = fc.uniqueArray(fc.tuple(safeKeyArb, jsonValueArb), {
      selector: ([k]) => k,
      maxLength: 8,
    });

    fc.assert(
      fc.property(entryArb, (entries) => {
        const forward: JsonObject = Object.fromEntries(entries);
        const reversed: JsonObject = Object.fromEntries([...entries].reverse());

        const c1 = canonicalJson(forward);
        const c2 = canonicalJson(reversed);
        expect(c1).toBe(c2);
        expect(JSON.parse(c1)).toEqual(forward);
      }),
    );
  });
});

describe('crypto properties', () => {
  test('round-trips arbitrary UTF-8 plaintexts across key rotations and reencryption', () => {
    const cryptoApi = createCrypto({ keyring: memoryKeyringSource() });

    fc.assert(
      fc.property(fc.string({ maxLength: 512 }), (plaintext) => {
        const encrypted = cryptoApi.encrypt(plaintext);
        expect(cryptoApi.isLegacyCiphertext(encrypted)).toBe(false);
        expect(cryptoApi.isEncryptedWithActiveKey(encrypted)).toBe(true);
        expect(cryptoApi.decrypt(encrypted)).toBe(plaintext);

        // Distinct IV per encryption -> distinct ciphertexts for the same plaintext.
        const encryptedAgain = cryptoApi.encrypt(plaintext);
        expect(encryptedAgain).not.toBe(encrypted);
        expect(cryptoApi.decrypt(encryptedAgain)).toBe(plaintext);
      }),
    );

    // After key rotation, old ciphertexts still decrypt and reencrypt moves them to the active key.
    const beforeRotate = cryptoApi.encrypt('secret-before-rotation');
    cryptoApi.rotateKey();
    expect(cryptoApi.isEncryptedWithActiveKey(beforeRotate)).toBe(false);
    expect(cryptoApi.decrypt(beforeRotate)).toBe('secret-before-rotation');

    const reencrypted = cryptoApi.reencrypt(beforeRotate);
    expect(reencrypted).not.toBeNull();
    expect(cryptoApi.isEncryptedWithActiveKey(reencrypted!)).toBe(true);
    expect(cryptoApi.decrypt(reencrypted!)).toBe('secret-before-rotation');
  });

  test('decrypt never throws on arbitrary strings and rejects tampered ciphertexts', () => {
    const cryptoApi = createCrypto({ keyring: memoryKeyringSource() });

    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (garbage) => {
        expect(cryptoApi.decrypt(garbage)).toBeNull();
      }),
    );

    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 128 }), (plaintext) => {
        const encrypted = cryptoApi.encrypt(plaintext);
        const parts = encrypted.split(':');
        // Flip the first hex char of the authTag (parts[3]).
        const tag = parts[3]!;
        const flipped = (tag[0] === '0' ? '1' : '0') + tag.slice(1);
        const tampered = [parts[0], parts[1], parts[2], flipped, parts[4]].join(':');
        expect(cryptoApi.decrypt(tampered)).toBeNull();
      }),
    );
  });
});

describe('ansi properties', () => {
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);

  const csiArb = fc
    .array(fc.integer({ min: 0, max: 99 }), { minLength: 1, maxLength: 3 })
    .map((codes) => `${esc}[${codes.join(';')}m`);

  const oscArb = fc
    .string({ maxLength: 20 })
    .filter((s) => !s.includes(bel) && !s.includes(esc))
    .map((title) => `${esc}]0;${title}${bel}`);

  const plainChunkArb = fc.string({ maxLength: 20 }).filter((s) => !s.includes(esc));

  test('stripAnsi removes injected CSI/OSC sequences, is idempotent, and leaves hasAnsi false', () => {
    const chunksArb = fc.array(fc.tuple(plainChunkArb, fc.oneof(csiArb, oscArb)), {
      maxLength: 8,
    });

    fc.assert(
      fc.property(chunksArb, plainChunkArb, (pairs, tail) => {
        const expectedPlain = pairs.map(([p]) => p).join('') + tail;
        const decorated = pairs.map(([p, seq]) => p + seq).join('') + tail;

        const stripped = stripAnsi(decorated);
        expect(stripped).toBe(expectedPlain);
        expect(stripAnsi(stripped)).toBe(stripped);
        expect(hasAnsi(stripped)).toBe(false);
        if (pairs.length > 0) {
          expect(hasAnsi(decorated)).toBe(true);
        }
      }),
    );
  });
});

describe('median properties', () => {
  const finiteNumArb = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });

  test('is invariant to permutation, bounded by [min, max], and does not mutate input', () => {
    fc.assert(
      fc.property(fc.array(finiteNumArb, { minLength: 1, maxLength: 40 }), (nums) => {
        const snapshot = [...nums];
        const m = median(nums);
        expect(nums).toEqual(snapshot);
        expect(m).not.toBeNull();

        const min = Math.min(...nums);
        const max = Math.max(...nums);
        expect(m!).toBeGreaterThanOrEqual(min);
        expect(m!).toBeLessThanOrEqual(max);

        const reversed = [...nums].reverse();
        expect(median(reversed)).toBe(m);
      }),
    );
  });
});

describe('pruneSlidingWindowHits properties', () => {
  test('keeps only timestamps strictly within windowMs and deletes empty buckets', () => {
    const bucketArb = fc.dictionary(
      fc.string({ minLength: 1, maxLength: 12 }),
      fc.array(fc.integer({ min: 0, max: 100_000 }), { maxLength: 20 }),
      { maxKeys: 10 },
    );

    fc.assert(
      fc.property(
        bucketArb,
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (rawBuckets, windowMs, now) => {
          const hits: SlidingWindowHits = new Map(
            Object.entries(rawBuckets).map(([k, ts]) => [k, [...ts]]),
          );
          pruneSlidingWindowHits(hits, windowMs, now);

          for (const [key, timestamps] of hits) {
            expect(timestamps.length).toBeGreaterThan(0);
            for (const t of timestamps) {
              expect(now - t).toBeLessThan(windowMs);
            }
            const original = rawBuckets[key] ?? [];
            expect(timestamps).toEqual(original.filter((t) => now - t < windowMs));
          }

          // Idempotent for the same (windowMs, now).
          const afterFirst = new Map([...hits.entries()].map(([k, v]) => [k, [...v]]));
          pruneSlidingWindowHits(hits, windowMs, now);
          expect(hits).toEqual(afterFirst);
        },
      ),
    );
  });
});
