import {
  type EmulatorStartPreferences,
  parseStartPreferences,
} from '@funny/shared/emulator-controls';
import { create } from 'zustand';

import { metric } from '@/lib/telemetry';

/**
 * How the Device panel starts an emulator, saved on this device: the two
 * choices of the menu beside Start that hold for every start. Cold boot and
 * wipe data are one-off actions of the same menu, never saved.
 */
interface EmulatorStartState extends EmulatorStartPreferences {
  setPreference: (key: keyof EmulatorStartPreferences, value: boolean) => void;
}

const STORAGE_KEY = 'device_panel_emulator_start';
const DEFAULTS: EmulatorStartPreferences = { headless: false, saveState: false };

function readPreferences(): EmulatorStartPreferences {
  try {
    return parseStartPreferences(localStorage.getItem(STORAGE_KEY)) ?? DEFAULTS;
  } catch {
    // localStorage unavailable
    return DEFAULTS;
  }
}

export const useEmulatorStartStore = create<EmulatorStartState>()((set, get) => ({
  ...readPreferences(),
  setPreference: (key, value) => {
    set({ [key]: value });
    const { headless, saveState } = get();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ headless, saveState }));
    } catch {
      // localStorage unavailable
    }
    metric('device.emulator_start_preference', 1, {
      unit: '1',
      type: 'sum',
      attributes: { key, value: String(value) },
    });
  },
}));
