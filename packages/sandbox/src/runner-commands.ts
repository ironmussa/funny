/**
 * What the host runs on a machine to install and start the runner, per operating
 * system (openspec sandbox-desktop-variants, D6). Callers ask here for the
 * variant's commands and never tell the systems apart themselves.
 */

import { sandboxVariantSystem, type SandboxVariant } from '@funny/shared/sandbox-variant';
import { okAsync, type ResultAsync } from 'neverthrow';

import type { SandboxError, SandboxHandle, SandboxProvider } from './contract.js';
import {
  linuxProjectParentCommand,
  linuxStartCommand,
  RUNNER_INSTALL_SCRIPT,
  variantInstallScript,
} from './runner-install-script.js';
import {
  WINDOWS_DESKTOP_INSTALL_SCRIPT,
  WINDOWS_RUNNER_INSTALL_SCRIPT,
  windowsProjectParentCommand,
  windowsStartCommand,
} from './windows-install-script.js';

export interface RunnerCommands {
  /** What the variant's machine needs besides the runner, run before `installScript`. */
  variantScript?: string;
  installScript: string;
  /** The command that starts the runner with `envFile`, again if it runs. */
  start(
    provider: SandboxProvider,
    handle: SandboxHandle,
    envFile: string,
  ): ResultAsync<string, SandboxError>;
  /** Makes the folder a project is cloned into. `parent` is a checked absolute path. */
  projectParent(parent: string): string;
}

export function runnerCommandsFor(variant: SandboxVariant): RunnerCommands {
  if (sandboxVariantSystem(variant) === 'windows') {
    return {
      variantScript: WINDOWS_DESKTOP_INSTALL_SCRIPT,
      installScript: WINDOWS_RUNNER_INSTALL_SCRIPT,
      start: (_provider, _handle, envFile) => okAsync(windowsStartCommand(envFile)),
      projectParent: windowsProjectParentCommand,
    };
  }
  return {
    variantScript: variantInstallScript(variant),
    installScript: RUNNER_INSTALL_SCRIPT,
    start: linuxStartCommand,
    projectParent: linuxProjectParentCommand,
  };
}
