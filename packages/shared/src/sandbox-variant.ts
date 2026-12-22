/**
 * The kinds of machine a sandbox can be (openspec sandbox-variants). `base` is
 * a Linux box with the runner; `android` also runs Android, reachable with adb.
 */
export const SANDBOX_VARIANTS = ['base', 'android'] as const;

export type SandboxVariant = (typeof SANDBOX_VARIANTS)[number];

/** Set by the server in a sandbox runner's env file; absent on any other runner. */
export const SANDBOX_VARIANT_ENV = 'FUNNY_SANDBOX_VARIANT';

/** A stored or received variant; an absent or unknown one is `base`. */
export function sandboxVariantOf(value: string | null | undefined): SandboxVariant {
  return SANDBOX_VARIANTS.find((variant) => variant === value) ?? 'base';
}
