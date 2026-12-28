import { create } from 'zustand';

/**
 * The threads whose agent used an Android emulator or device (`funny_device`)
 * in this tab: the sidebar marks them with a phone, as it marks the threads
 * that used the desktop. Fed by the live `agent:tool_call` events
 * (`noteDeviceToolCall`); nothing is persisted, so a reload starts unmarked.
 * The mark goes when the agent stops its emulator, and when the Device panel
 * finds that no device is left.
 */

interface DeviceUsageState {
  usedBy: Record<string, true>;
  markUsed: (threadId: string) => void;
  clearThread: (threadId: string) => void;
  /** No device is connected any more: no thread is using one. */
  clearAll: () => void;
}

export const useDeviceUsageStore = create<DeviceUsageState>()((set) => ({
  usedBy: {},
  markUsed: (threadId) =>
    set((state) =>
      state.usedBy[threadId] ? state : { usedBy: { ...state.usedBy, [threadId]: true } },
    ),
  clearThread: (threadId) =>
    set((state) => {
      if (!state.usedBy[threadId]) return state;
      const { [threadId]: _removed, ...usedBy } = state.usedBy;
      return { usedBy };
    }),
  clearAll: () => set((state) => (Object.keys(state.usedBy).length > 0 ? { usedBy: {} } : state)),
}));

const DEVICE_TOOL_PREFIX = 'mcp__funny_device__';
/** Tools that only ask which devices there are, or for one: calling one uses no device. */
const LOOKUP_TOOLS = new Set(['device_status', 'device_list', 'device_connect_phone']);

/**
 * Marks the thread when its agent called a `funny_device` tool that works on a
 * device, and unmarks it when the agent stops its emulator.
 */
export function noteDeviceToolCall(threadId: string, toolName: string): void {
  if (!toolName.startsWith(DEVICE_TOOL_PREFIX)) return;
  const tool = toolName.slice(DEVICE_TOOL_PREFIX.length);
  if (LOOKUP_TOOLS.has(tool)) return;
  const { markUsed, clearThread } = useDeviceUsageStore.getState();
  if (tool === 'device_stop') clearThread(threadId);
  else markUsed(threadId);
}

/** Whether this thread's agent used an Android device (the sidebar's phone mark). */
export function useThreadUsesDevice(threadId: string): boolean {
  return useDeviceUsageStore((s) => !!s.usedBy[threadId]);
}
