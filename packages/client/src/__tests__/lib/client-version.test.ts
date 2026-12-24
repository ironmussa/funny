import { afterEach, expect, test } from 'bun:test';

import { BUILD_INFO } from '@/lib/build-info';
import { clientVersion } from '@/lib/telemetry-identity';

afterEach(() => document.head.replaceChildren());

test('a built page reports the commit it was built from', () => {
  expect(clientVersion()).toBe(BUILD_INFO.commit);
});

test('a dev page reports the commit the dev server named when it served it', () => {
  const meta = document.createElement('meta');
  meta.name = 'funny-build';
  meta.content = 'a1b2c3d4-dirty';
  document.head.append(meta);

  expect(clientVersion()).toBe('a1b2c3d4-dirty');
});
