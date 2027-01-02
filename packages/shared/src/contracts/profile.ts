/**
 * `/api/profile` input schemas (the `@funny/api` `profile` router and REST).
 * `updateProfileBody` is `UpdateProfileRequest` as a schema; unknown keys are
 * dropped, as the REST route always ignored them.
 */

import { z } from 'zod';

import type { EffortLevel } from '../primitives.js';
import { PROVIDER_IDS } from '../provider-descriptors.js';
import type { UpdateProfileRequest, UserProfile } from '../types/auth.js';
import { agentThreadModelsSchema } from './agent-thread-models.js';
import { autoModelLevelChangesSchema } from './auto-model.js';
import { threadMessageLimitChangesSchema } from './thread-messages.js';

/** Agent providers available in project and utility model settings. */
export const UTILITY_MODEL_AGENT_PROVIDERS = PROVIDER_IDS;

/** Direct LLM API backends (plus legacy `claude-sdk` alias) kept for compatibility. */
export const UTILITY_MODEL_LLM_PROVIDERS = [
  'claude-sdk',
  'anthropic',
  'openai',
  'ollama',
  'openai-compatible',
] as const;

/** The backends a helper generation (thread recap, commit message) can run on. */
export const UTILITY_MODEL_PROVIDERS = [
  ...UTILITY_MODEL_AGENT_PROVIDERS,
  ...UTILITY_MODEL_LLM_PROVIDERS,
] as const;

/** Effort levels accepted by a utility model setting. */
export const UTILITY_MODEL_EFFORT_LEVELS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly EffortLevel[];

/** Providers that take a `baseURL`; `openai-compatible` cannot work without one. */
const BASE_URL_PROVIDERS: ReadonlySet<string> = new Set(['ollama', 'openai-compatible']);

/**
 * The model a user picked for helper generations (openspec `thread-recap`, D4),
 * stored as JSON in `user_profiles.utility_model`. `null` means the default,
 * see `resolveUtilityModel`.
 */
export const UtilityModelSetting = z
  .object({
    provider: z.enum(UTILITY_MODEL_PROVIDERS),
    model: z.string().min(1),
    effort: z.enum(UTILITY_MODEL_EFFORT_LEVELS).optional(),
    baseURL: z.string().min(1).optional(),
  })
  .superRefine((setting, ctx) => {
    if (setting.provider === 'openai-compatible' && !setting.baseURL) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseURL'],
        message: 'baseURL is required for an openai-compatible provider',
      });
    } else if (setting.baseURL !== undefined && !BASE_URL_PROVIDERS.has(setting.provider)) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseURL'],
        message: `baseURL is not used by the ${setting.provider} provider`,
      });
    }
  });

export type UtilityModelSetting = z.infer<typeof UtilityModelSetting>;

const DEFAULT_UTILITY_MODEL: UtilityModelSetting = { provider: 'claude', model: 'haiku' };

/** The model a helper generation runs on: the user's setting, or Claude Haiku. */
export function resolveUtilityModel(setting: UtilityModelSetting | null): UtilityModelSetting {
  return setting ?? { ...DEFAULT_UTILITY_MODEL };
}

/** Default absence (minutes) before a thread recap is offered (thread-recap). */
export const DEFAULT_THREAD_RECAP_MIN_ABSENCE_MINUTES = 5;

/** Accepted range for `threadRecapMinAbsenceMinutes`: one minute to one day. */
export const THREAD_RECAP_MIN_ABSENCE_LIMITS = { min: 1, max: 1440 } as const;

/** Default number of Android emulators that run at once (device-emulator-queue). */
export const DEFAULT_DEVICE_MAX_EMULATORS = 1;

/** Accepted range for `deviceMaxEmulators`. */
export const DEVICE_MAX_EMULATORS_LIMITS = { min: 1, max: 8 } as const;

export const updateProfileBody = z.object({
  gitName: z.string().optional(),
  gitEmail: z.string().optional(),
  providerKey: z.object({ id: z.string().min(1), value: z.string().nullable() }).optional(),
  githubToken: z.string().nullable().optional(),
  assemblyaiApiKey: z.string().nullable().optional(),
  setupCompleted: z.boolean().optional(),
  defaultEditor: z.string().optional(),
  useInternalEditor: z.boolean().optional(),
  terminalShell: z.string().optional(),
  toolPermissions: z.record(z.string(), z.string()).optional(),
  theme: z.string().optional(),
  utilityModel: UtilityModelSetting.nullable().optional(),
  threadRecapEnabled: z.boolean().optional(),
  desktopToolsEnabled: z.boolean().optional(),
  desktopFramesEnabled: z.boolean().optional(),
  desktopCursorEnabled: z.boolean().optional(),
  desktopHeadedEnabled: z.boolean().optional(),
  deviceMaxEmulators: z
    .number()
    .int()
    .min(DEVICE_MAX_EMULATORS_LIMITS.min)
    .max(DEVICE_MAX_EMULATORS_LIMITS.max)
    .optional(),
  threadMessageLimits: threadMessageLimitChangesSchema.optional(),
  agentThreadModels: agentThreadModelsSchema.optional(),
  autoModelLevels: autoModelLevelChangesSchema.optional(),
  threadRecapMinAbsenceMinutes: z
    .number()
    .int()
    .min(THREAD_RECAP_MIN_ABSENCE_LIMITS.min)
    .max(THREAD_RECAP_MIN_ABSENCE_LIMITS.max)
    .optional(),
}) satisfies z.ZodType<UpdateProfileRequest>;

/**
 * The profile of a user who never saved one has no row yet: the server answers
 * the defaults, without `id` and timestamps.
 */
export type ProfileResponse = UserProfile | Omit<UserProfile, 'id' | 'createdAt' | 'updatedAt'>;
