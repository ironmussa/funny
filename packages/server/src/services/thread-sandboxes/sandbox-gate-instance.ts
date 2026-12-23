/**
 * The process's sandbox gate, set by the sandbox lifecycle. Apart from
 * `sandbox-gate.ts` so the code that puts threads in line does not import the
 * code that starts them. Without a gate (the lifecycle is not running) a
 * thread stays in line until one starts.
 */

import type { SandboxGate } from './sandbox-gate.js';

let current: SandboxGate | null = null;

export function setSandboxGate(gate: SandboxGate | null): void {
  current = gate;
}

export const sandboxGate = (): SandboxGate | null => current;
