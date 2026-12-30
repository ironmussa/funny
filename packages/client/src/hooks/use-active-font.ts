import { useSyncExternalStore } from 'react';

import {
  activeFontStack,
  type FontVariable,
  subscribeActiveFonts,
} from '@/platform/web/active-fonts';

/** The font stack in use for `variable`; follows the theme and Settings > Appearance. */
export function useActiveFont(variable: FontVariable): string {
  return useSyncExternalStore(subscribeActiveFonts, () => activeFontStack(variable));
}
