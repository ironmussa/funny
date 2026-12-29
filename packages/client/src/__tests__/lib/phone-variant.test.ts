import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MOBILE_QUERY } from '@/hooks/use-mobile';

// The CSS variant and the hook must agree on what a phone is, or a phone gets half its layout.
describe('the phone: variant', () => {
  test('uses the query of the phone layout', () => {
    const css = readFileSync(join(__dirname, '../../globals.css'), 'utf8');
    const query = /@custom-variant phone \{\s*@media ([^{]+?)\s*\{/.exec(css)?.[1];
    expect(query?.replace(/\s+/g, ' ')).toBe(MOBILE_QUERY);
  });
});
