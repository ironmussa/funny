import { create } from 'zustand';

/**
 * Counts the runner's `device-session:leases` events: a thread got, gave back or
 * waits for a device. The event carries nothing; the Device panel reads the
 * device status again when the count changes.
 */
interface DeviceReservationsState {
  changes: number;
  noteChange: () => void;
}

export const useDeviceReservationsStore = create<DeviceReservationsState>()((set) => ({
  changes: 0,
  noteChange: () => set((state) => ({ changes: state.changes + 1 })),
}));
