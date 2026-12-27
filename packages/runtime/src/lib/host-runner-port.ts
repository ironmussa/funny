/**
 * The runner an agent's process runs on. Every command a runner starts for an
 * agent (its shell, a `funny_run_command` job, a check) carries that runner's
 * port, so a runner started from one refuses the same port: `kill-port` would
 * force-kill the runner the agent lives on, and the new one would take over its
 * server connection.
 */
import { DEFAULT_RUNNER_PORT } from '../kill-port-target.js';

export const HOST_RUNNER_PORT_VAR = 'FUNNY_HOST_RUNNER_PORT';

/** The port a runner with this environment listens on. */
export function runnerPort(env: NodeJS.ProcessEnv = process.env): number {
  return Number(env.RUNNER_PORT) || DEFAULT_RUNNER_PORT;
}

/** What this runner adds to the environment of the commands it starts for an agent. */
export function hostRunnerEnv(env: NodeJS.ProcessEnv = process.env) {
  return { [HOST_RUNNER_PORT_VAR]: String(runnerPort(env)) };
}

/** Why a process with this environment may not take `port` (null: it may). */
function hostRunnerPortProblem(port: number, env: NodeJS.ProcessEnv): string | null {
  if (Number(env[HOST_RUNNER_PORT_VAR]) !== port) return null;
  return (
    `Port ${port} belongs to the funny runner this command runs on; taking it would stop that ` +
    'runner and every agent on it. Nothing was stopped or started. To run another funny use ' +
    '`bun run dev:instance`; if you meant another project, check the working directory ' +
    `(${process.cwd()}).`
  );
}

/** Ends this process, before it stops or starts anything, when `port` is its host runner's. */
export function refuseHostRunnerPort(port: number): void {
  const problem = hostRunnerPortProblem(port, process.env);
  if (!problem) return;
  console.error(`[funny-runner] ${problem}`);
  process.exit(1);
}
