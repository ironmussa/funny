/**
 * The server's runner transport for the work an automation's run does outside
 * a request: its follow-ups and the removal of its workspace.
 *
 * @domain subdomain: Automation
 * @domain type: factory
 * @domain layer: infrastructure
 */

import type { RunnerPorts } from './runner-thread-launcher.js';

let ports: RunnerPorts | null = null;

/** Set when the scheduler starts. */
export function setRunRunnerPorts(runnerPorts: RunnerPorts): void {
  ports = runnerPorts;
}

export const runRunnerPorts = (): RunnerPorts | null => ports;
