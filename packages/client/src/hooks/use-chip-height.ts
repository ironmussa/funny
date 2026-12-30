import { CHIP_SIZE_PX, useSettingsStore } from '@/stores/settings-store';

/**
 * The chips' height in px at the current font size setting, for code that places
 * things with px arithmetic (the History graph). CSS reads the same value: `h-chip`.
 */
export function useChipHeight(): number {
  return useSettingsStore((s) => CHIP_SIZE_PX[s.fontSize].height);
}
