/**
 * The kinds of machine a sandbox can be (openspec sandbox-variants,
 * sandbox-desktop-variants). `base` is a Linux box with the runner; `android`
 * also runs Android, reachable with adb; `desktop` also has a virtual display.
 */
export const SANDBOX_VARIANTS = ['base', 'android', 'desktop'] as const;

export type SandboxVariant = (typeof SANDBOX_VARIANTS)[number];

/** What a machine has for its thread's agent, beyond a plain Linux. */
export type SandboxFeature = 'android' | 'desktop';

/** The one place that says what each variant has: ask `sandboxVariantHas`, never compare ids. */
const VARIANT_FEATURES: Record<SandboxVariant, readonly SandboxFeature[]> = {
  base: [],
  android: ['android'],
  desktop: ['desktop'],
};

/** Set by the server in a sandbox runner's env file; absent on any other runner. */
export const SANDBOX_VARIANT_ENV = 'FUNNY_SANDBOX_VARIANT';

/** A stored or received variant; an absent or unknown one is `base`. */
export function sandboxVariantOf(value: string | null | undefined): SandboxVariant {
  return SANDBOX_VARIANTS.find((variant) => variant === value) ?? 'base';
}

/** Whether a machine of this (stored or received) variant has `feature`. */
export function sandboxVariantHas(
  value: string | null | undefined,
  feature: SandboxFeature,
): boolean {
  return VARIANT_FEATURES[sandboxVariantOf(value)].includes(feature);
}
