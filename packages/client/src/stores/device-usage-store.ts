import { create } from 'zustand';

/**
 * The threads whose agent used an Android emulator or device (`funny_device`)
 * in this tab: the sidebar marks them with a phone, as it marks the threads
 * that used the desktop. Fed by the live `agent:tool_call` events
 * (`noteDeviceToolCall`); nothing is persisted, so a reload starts unmarked.
 */

interface DeviceUsageState {
  usedBy: Record<string, true>;
  markUsed: (threadId: string) => void;
  clearThread: (threadId: string) => void;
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
}));

/** Whether a tool name is one of the `funny_device` MCP tools. */
function isDeviceToolName(name: string): boolean {
  return name.startsWith('mcp__funny_device__');
}

/** Marks the thread when its agent called a `funny_device` tool. */
export function noteDeviceToolCall(threadId: string, toolName: string): void {
  if (isDeviceToolName(toolName)) useDeviceUsageStore.getState().markUsed(threadId);
}

/** Whether this thread's agent used an Android device (the sidebar's phone mark). */
export function useThreadUsesDevice(threadId: string): boolean {
  return useDeviceUsageStore((s) => !!s.usedBy[threadId]);
}
