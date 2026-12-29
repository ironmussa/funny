/**
 * The kinds of machine a sandbox can be (openspec sandbox-variants,
 * sandbox-desktop-variants). `base` is a Linux box with the runner; `android`
 * also runs Android, reachable with adb; `desktop` also has a virtual display;
 * `windows` is Windows Server with its desktop.
 */
export const SANDBOX_VARIANTS = ['base', 'android', 'desktop', 'windows'] as const;

export type SandboxVariant = (typeof SANDBOX_VARIANTS)[number];

/** What a machine has for its thread's agent, beyond a plain machine. */
export type SandboxFeature = 'android' | 'desktop';

/** The one place that says what each variant has: ask `sandboxVariantHas`, never compare ids. */
const VARIANT_FEATURES: Record<SandboxVariant, readonly SandboxFeature[]> = {
  base: [],
  android: ['android'],
  desktop: ['desktop'],
  windows: ['desktop'],
};

export type SandboxSystem = 'linux' | 'windows';

/** The operating system of a (stored or received) variant's machine. */
export function sandboxVariantSystem(value: string | null | undefined): SandboxSystem {
  return sandboxVariantOf(value) === 'windows' ? 'windows' : 'linux';
}

/**
 * Whether a machine of this variant can hold an agent to reading only. That
 * rests on bubblewrap, which Windows has no equal of; every triage and review of
 * the issue factory is such a thread.
 */
export function sandboxVariantRunsReadOnly(value: string | null | undefined): boolean {
  return sandboxVariantSystem(value) === 'linux';
}

/** Set by the server in a sandbox runner's env file; absent on any other runner. */
export const SANDBOX_VARIANT_ENV = 'FUNNY_SANDBOX_VARIANT';

/** Set to `1` when the thread's owner lets its sandbox copy work to a public repository. */
export const SANDBOX_PUBLIC_BACKUP_ENV = 'FUNNY_SANDBOX_PUBLIC_BACKUP';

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
