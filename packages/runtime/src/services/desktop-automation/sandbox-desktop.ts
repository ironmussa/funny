/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * The desktop of a sandbox that has one (openspec sandbox-desktop-variants):
 * a virtual display that belongs to the sandbox's one thread, not the user's
 * own computer. The Preferences that protect the user's desktop do not apply
 * there, and nobody sits in front of it to pick a window or answer a dialog.
 */

import { SANDBOX_VARIANT_ENV, sandboxVariantHas } from '@funny/shared/sandbox-variant';

/** True on the runner of a sandbox with a desktop: the server names the variant in its env file. */
export function isDesktopSandbox(env: NodeJS.ProcessEnv = process.env): boolean {
  return sandboxVariantHas(env[SANDBOX_VARIANT_ENV], 'desktop');
}
