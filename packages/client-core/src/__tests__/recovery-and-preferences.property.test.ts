import { describe, expect, test } from 'bun:test';

import { create } from '@bufbuild/protobuf';
import { ScopeKind, ScopeReferenceSchema } from '@funny/shared/browser-v1/common';
import { ApplicationEventSchema } from '@funny/shared/browser-v1/events';
import * as fc from 'fast-check';

import { BrowserEventRecoveryState } from '../browser-event-recovery.js';
import {
  installedFontChoice,
  installedFontFamily,
  parseFontChoice,
  sanitizeFontFamilyName,
} from '../stores/preferences.js';

describe('BrowserEventRecoveryState properties', () => {
  const scope = create(ScopeReferenceSchema, {
    kind: ScopeKind.THREAD,
    id: 't-1',
    parentId: 'p-1',
  });

  function makeEvent(eventId: string, sequence: bigint, revision: bigint) {
    return create(ApplicationEventSchema, {
      metadata: {
        eventId,
        sequence,
        revision,
        scope,
      },
    });
  }

  test('suppresses duplicates, enforces monotonic revision, detects gaps without mutating, and round-trips cursors', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            seqDelta: fc.integer({ min: 0, max: 3 }),
            revDelta: fc.integer({ min: -2, max: 3 }),
            reusePrevId: fc.boolean(),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (steps) => {
          const recovery = new BrowserEventRecoveryState(50);
          let lastSeq = 0n;
          let lastRev = 0n;
          let hasScope = false;
          let prevAcceptedId: string | null = null;
          let counter = 0;

          for (const step of steps) {
            const eventId = step.reusePrevId && prevAcceptedId ? prevAcceptedId : `ev-${++counter}`;
            const seq = hasScope ? lastSeq + BigInt(step.seqDelta) : 1n;
            const rev = hasScope ? lastRev + BigInt(step.revDelta) : 1n;

            const verdict = recovery.accept(makeEvent(eventId, seq, rev));

            if (step.reusePrevId && prevAcceptedId) {
              expect(verdict.kind).toBe('duplicate');
            } else if (hasScope && seq > lastSeq + 1n) {
              expect(verdict.kind).toBe('gap');
            } else if (hasScope && rev <= lastRev) {
              expect(verdict.kind).toBe('stale');
            } else {
              expect(verdict.kind).toBe('accepted');
              hasScope = true;
              lastSeq = seq;
              lastRev = rev;
              prevAcceptedId = eventId;
            }
          }

          // Cursor round-trip preserves per-scope lastSequence and lastRevision.
          const cursors = recovery.cursors();
          const restored = new BrowserEventRecoveryState(50);
          for (const c of cursors) restored.acceptCursor(c);
          expect(restored.cursors()).toEqual(cursors);
        },
      ),
    );
  });
});

describe('preferences font sanitization properties', () => {
  test('sanitizeFontFamilyName strips CSS-injection chars, bounds length <= 100, and is idempotent', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 160 }), (raw) => {
        const clean = sanitizeFontFamilyName(raw);
        if (clean !== null) {
          expect(clean.length).toBeGreaterThan(0);
          expect(clean.length).toBeLessThanOrEqual(100);
          expect(/["'`,;{}\\<>]/.test(clean)).toBe(false);
          // eslint-disable-next-line no-control-regex
          expect(/[\x00-\x1f\x7f]/.test(clean)).toBe(false);
          expect(sanitizeFontFamilyName(clean)).toBe(clean);

          const choice = installedFontChoice(raw);
          expect(choice).not.toBeNull();
          expect(installedFontFamily(choice!)).toBe(clean);
        }
      }),
    );
  });

  test('parseFontChoice never returns inherit when allowInherit is false and never throws', () => {
    fc.assert(
      fc.property(fc.option(fc.string({ maxLength: 120 }), { nil: null }), (raw) => {
        const parsed = parseFontChoice(raw, { fallback: 'theme', allowInherit: false });
        expect(parsed).not.toBe('inherit');
        expect(parsed.length).toBeGreaterThan(0);
      }),
    );
  });
});
