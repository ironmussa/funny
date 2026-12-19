import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  isAuthorizedClientSender,
  isAuthorizedRecoverySender,
  isPermissionAllowed,
  shouldOpenExternally,
} from '../security.js';

describe('desktop security properties', () => {
  const originArb = fc
    .tuple(
      fc.constantFrom('http', 'https'),
      fc.stringMatching(/^[a-z0-9-]{1,12}\.[a-z]{2,6}$/),
      fc.option(fc.integer({ min: 1024, max: 65535 }), { nil: undefined }),
    )
    .map(([scheme, host, port]) => (port ? `${scheme}://${host}:${port}` : `${scheme}://${host}`));

  test('isAuthorizedClientSender fails closed on mismatched sender, missing frame, or different/opaque origin', () => {
    const clientWc = { id: 1 };
    const otherWc = { id: 2 };

    fc.assert(
      fc.property(originArb, originArb, (allowed, actual) => {
        // Wrong webContents -> always false.
        expect(
          isAuthorizedClientSender(
            { sender: otherWc, senderFrame: { url: `${allowed}/app` } },
            clientWc,
            allowed,
          ),
        ).toBe(false);

        // Missing senderFrame -> always false.
        expect(
          isAuthorizedClientSender({ sender: clientWc, senderFrame: null }, clientWc, allowed),
        ).toBe(false);

        // Origin equality controls access.
        expect(
          isAuthorizedClientSender(
            { sender: clientWc, senderFrame: { url: `${actual}/some/path` } },
            clientWc,
            allowed,
          ),
        ).toBe(actual === allowed);
      }),
    );

    // Opaque origins (`data:`, `file:`, `javascript:`) are never authorized.
    fc.assert(
      fc.property(
        originArb,
        fc.constantFrom('data:text/html,<h1>x</h1>', 'file:///etc/passwd', 'javascript:alert(1)'),
        (allowed, opaqueUrl) => {
          expect(
            isAuthorizedClientSender(
              { sender: clientWc, senderFrame: { url: opaqueUrl } },
              clientWc,
              allowed,
            ),
          ).toBe(false);
          // Recovery sender rejects data:text/html when recoveryActive is false.
          expect(
            isAuthorizedRecoverySender(
              { sender: clientWc, senderFrame: { url: opaqueUrl } },
              clientWc,
              allowed,
              false,
            ),
          ).toBe(false);
        },
      ),
    );
  });

  test('shouldOpenExternally rejects non-http(s) schemes and same-origin URLs', () => {
    fc.assert(
      fc.property(
        originArb,
        originArb,
        fc.constantFrom('file:', 'javascript:', 'data:', 'mailto:'),
        (allowed, other, nonHttpScheme) => {
          expect(shouldOpenExternally(`${allowed}/threads`, allowed)).toBe(false);
          expect(shouldOpenExternally(`${other}/docs`, allowed)).toBe(other !== allowed);
          expect(shouldOpenExternally(`${nonHttpScheme}//example.com`, allowed)).toBe(false);
        },
      ),
    );
  });

  test('isPermissionAllowed denies camera/empty media requests and denies any non-matching origin', () => {
    fc.assert(
      fc.property(
        originArb,
        originArb,
        fc.constantFrom(
          'local-fonts',
          'clipboard-sanitized-write',
          'clipboard-read',
          'notifications',
          'media',
          'geolocation',
          'midi',
        ),
        (allowed, requesting, permission) => {
          if (requesting !== allowed) {
            expect(
              isPermissionAllowed(permission, requesting, allowed, { mediaTypes: ['audio'] }),
            ).toBe(false);
          }
          // Camera (`video`) is never allowed even from the exact allowed origin.
          expect(isPermissionAllowed('media', allowed, allowed, { mediaTypes: ['video'] })).toBe(
            false,
          );
          expect(
            isPermissionAllowed('media', allowed, allowed, { mediaTypes: ['audio', 'video'] }),
          ).toBe(false);
          expect(isPermissionAllowed('media', allowed, allowed, { mediaTypes: [] })).toBe(false);
        },
      ),
    );
  });
});
