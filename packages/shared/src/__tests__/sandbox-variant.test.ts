import { describe, expect, test } from 'bun:test';

import { SANDBOX_VARIANTS, sandboxVariantHas, sandboxVariantOf } from '../sandbox-variant.js';

describe('sandbox variants', () => {
  test('says what each variant has', () => {
    const table = SANDBOX_VARIANTS.map((variant) => ({
      variant,
      android: sandboxVariantHas(variant, 'android'),
      desktop: sandboxVariantHas(variant, 'desktop'),
    }));
    expect(table).toEqual([
      { variant: 'base', android: false, desktop: false },
      { variant: 'android', android: true, desktop: false },
      { variant: 'desktop', android: false, desktop: true },
    ]);
  });

  test('an absent or unknown variant is a base machine, with nothing more', () => {
    for (const value of [undefined, null, '', 'windows-95']) {
      expect(sandboxVariantOf(value)).toBe('base');
      expect(sandboxVariantHas(value, 'desktop')).toBe(false);
      expect(sandboxVariantHas(value, 'android')).toBe(false);
    }
  });
});
