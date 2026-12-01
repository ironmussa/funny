/**
 * The port kill-port frees: an explicit argument, or the runner's own port.
 *
 * Never `PORT`: the dev scripts load the repository's `.env` into both the
 * server and the runner, and there `PORT` is the SERVER's port. Freeing it
 * killed the server every time the runner started or reloaded.
 */
export const DEFAULT_RUNNER_PORT = 3003;

export function killPortTarget(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  return Number(argv[2]) || Number(env.RUNNER_PORT) || DEFAULT_RUNNER_PORT;
}
