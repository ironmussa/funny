import { buildChildEnv } from '@funny/shared/lib/child-env';

type PiSdk = typeof import('@earendil-works/pi-coding-agent');
type PiExtensionApi = import('@earendil-works/pi-coding-agent').ExtensionAPI;
type PiSettings = ReturnType<PiSdk['SettingsManager']['create']>;

export interface PiShellOptions {
  cwd: string;
  /** What funny delivers to this agent; it wins over what the runner has. */
  env: NodeJS.ProcessEnv | undefined;
  settings: Pick<PiSettings, 'getShellPath' | 'getShellCommandPrefix'>;
}

/**
 * Replaces pi's shell tools with the same ones in an agent's environment.
 *
 * pi runs inside the runner, so its own tools give a command the runner's whole
 * `process.env`: funny's ports and secrets, and none of the agent's variables.
 * The hook gets that environment with pi's bin folder and `PI_*` variables
 * already in it, so they stay. A user's extension that brings its own `bash`
 * still wins, since pi loads it before funny's.
 */
export function registerPiShell(
  pi: Pick<PiExtensionApi, 'registerTool'>,
  sdk: Pick<PiSdk, 'createBashToolDefinition' | 'createPowerShellToolDefinition'>,
  { cwd, env, settings }: PiShellOptions,
): void {
  const spawnHook = <T extends { env: NodeJS.ProcessEnv }>(context: T): T => ({
    ...context,
    env: buildChildEnv(env, context.env),
  });
  // Pi's settings and the thread's tool lists decide whether a shell is active, not its registration.
  const defaultActive = false;
  pi.registerTool({
    ...sdk.createBashToolDefinition(cwd, {
      commandPrefix: settings.getShellCommandPrefix(),
      shellPath: settings.getShellPath(),
      spawnHook,
    }),
    defaultActive,
  });
  pi.registerTool({ ...sdk.createPowerShellToolDefinition(cwd, { spawnHook }), defaultActive });
}
