/**
 * What the Device panel shows of a runner's device reservations (openspec
 * `device-emulator-queue`): which thread holds each device, and the threads in
 * line for an emulator, first one first.
 */

interface ReservationThread {
  threadId: string;
  title: string;
}

export interface DeviceReservation extends ReservationThread {
  serial: string;
  /** The emulator's AVD; null for a phone. */
  avd: string | null;
  state: 'starting' | 'ready' | 'releasing';
  since: number;
  /** funny started this emulator for the thread, and stops it with the reservation. */
  startedForAgent: boolean;
}

export interface DeviceLinePlace extends ReservationThread {
  avd: string;
  since: number;
}

export interface DeviceReservations {
  /** How many emulators may run at once (the user's setting). */
  limit: number;
  /** How many run or start now, whoever started them. */
  running: number;
  leases: DeviceReservation[];
  line: DeviceLinePlace[];
}
