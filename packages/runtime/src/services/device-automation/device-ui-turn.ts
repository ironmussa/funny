/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * One user of UI Automation at a time per device (openspec
 * `agent-device-engine`, D6). Android gives it to a single process, and a second
 * one crashes: a snapshot (`uiautomator dump`) and a two-finger gesture that an
 * agent asks for at once wait for each other here.
 */

import { ResultAsync } from 'neverthrow';

const tails = new Map<string, Promise<unknown>>();

/** Run `task` once what already uses UI Automation on `serial` has ended. */
export function inUiTurn<T, E>(serial: string, task: () => ResultAsync<T, E>): ResultAsync<T, E> {
  const turn = (tails.get(serial) ?? Promise.resolve()).then(() => task());
  const tail = turn.catch(() => undefined);
  tails.set(serial, tail);
  void tail.then(() => {
    if (tails.get(serial) === tail) tails.delete(serial);
  });
  return new ResultAsync(turn);
}
