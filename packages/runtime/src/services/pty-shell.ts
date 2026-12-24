import { log } from '../lib/logger.js';
import { detectShells } from './shell-detector.js';

export interface ShellCommand {
  exe: string;
  args: string[];
}

export function resolveShell(shellId: string | undefined, backendName: string): ShellCommand {
  if (!shellId || shellId === 'default') {
    return { exe: process.env.SHELL || 'bash', args: [] };
  }

  const detected = detectShells().find((s) => s.id === shellId);
  if (detected) {
    return { exe: detected.path, args: [] };
  }

  log.warn(`Unknown shell id in ${backendName} backend — falling back to default`, {
    namespace: `pty-${backendName}`,
    requested: shellId,
  });
  return { exe: process.env.SHELL || 'bash', args: [] };
}
