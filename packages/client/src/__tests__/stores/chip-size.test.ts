import { describe, expect, test } from 'bun:test';

import { BRANCH_CHIP_HEIGHT_PX } from '@/components/BranchBadge';
import { CHIP_SIZE_PX } from '@/stores/settings-store';

describe('CHIP_SIZE_PX', () => {
  // Every chip (branch, label, PR, git stats, powerline) has one height, the
  // History graph's ref chip height, at every font size setting.
  test('gives every font size setting the branch chip height', () => {
    for (const size of Object.values(CHIP_SIZE_PX)) {
      expect(size.height).toBe(BRANCH_CHIP_HEIGHT_PX);
    }
  });

  // Regression: at Large the chips followed the 16px root (11.4px text, 12px
  // icons, 18px tall) and looked bulky beside the rows they sit in.
  test('keeps the Large chips compact', () => {
    expect(CHIP_SIZE_PX.large.font).toBeLessThanOrEqual(11);
    expect(CHIP_SIZE_PX.large.icon).toBeLessThanOrEqual(11);
    expect(CHIP_SIZE_PX.large.font).toBeGreaterThanOrEqual(CHIP_SIZE_PX.default.font);
  });
});
