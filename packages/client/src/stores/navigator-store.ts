import { create } from 'zustand';

const NAVIGATOR_HIDDEN_KEY = 'funny:navigator-hidden';

function readHidden(): boolean {
  try {
    return localStorage.getItem(NAVIGATOR_HIDDEN_KEY) === 'true';
  } catch {
    return false;
  }
}

interface NavigatorState {
  /** The user hid the left pane (the thread list or the view's navigator). Remembered on the device. */
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  toggle: () => void;
}

/** Whether the left pane is hidden by the user, toggled with the button at the top left corner (`PaneToggles`) or Ctrl+B. */
export const useNavigatorStore = create<NavigatorState>((set, get) => ({
  hidden: readHidden(),
  setHidden: (hidden) => {
    try {
      localStorage.setItem(NAVIGATOR_HIDDEN_KEY, String(hidden));
    } catch {
      // Storage unavailable: the choice lasts for this session only.
    }
    set({ hidden });
  },
  toggle: () => get().setHidden(!get().hidden),
}));
