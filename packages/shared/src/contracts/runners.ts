/**
 * Input schemas of the runner routes a user calls and the server answers itself
 * (served over tRPC, `@funny/api` `runners` and `projectRunners` routers, and by
 * the REST routes), and of the REST routes a runner calls itself (register,
 * enrollment start / poll, heartbeat, tasks).
 */

import { z, type ZodTypeAny } from 'zod';

import type {
  AdvertisedProvider,
  EnrollPollRequest,
  EnrollStartRequest,
  RunnerHeartbeatRequest,
  RunnerRegisterRequest,
  RunnerTaskResultRequest,
  UnavailableModel,
} from '../runner-protocol.js';
import { optionalField, requiredText } from '../validation/body-helpers.js';

export const assignRunnerProjectBody = z.object({
  projectId: z.string().min(1, 'Missing required fields: projectId, localPath'),
  /** The local path on the runner machine where this project repo lives. */
  localPath: z.string().min(1, 'Missing required fields: projectId, localPath'),
});

export const approveEnrollmentBody = z.object({
  userCode: z.string().min(1, 'Missing userCode'),
});

export const updateProjectRunnerSettingsBody = z.object({
  dedicatedRunnerId: z.string().min(1).nullable().optional(),
  /** Plaintext token to store (encrypted); `null` clears it; omitted = unchanged. */
  githubToken: z.string().min(1).max(512).nullable().optional(),
});

export const setGeneralRunnerBody = z.object({
  /** `null` clears the user's general runner. */
  runnerId: z.string().min(1).nullable(),
});

// ── Called by a runner ──────────────────────────────────
// The runner may be older or newer than the server: an unknown field is
// ignored, never refused, and an optional one may be absent.

const advertisedProvider = z.looseObject({
  id: z.string(),
  label: z.string(),
  models: z.looseObject({
    kind: z.enum(['static', 'dynamic']),
    defaultModel: z.string(),
    entries: z
      .array(
        z.looseObject({
          id: z.string(),
          label: z.string(),
          contextWindow: z.number(),
          i18nKey: z.string(),
        }),
      )
      .optional(),
  }),
  attachmentLimits: z.looseObject({
    inlineMaxBytes: z.number(),
    uploadMaxBytes: z.number(),
    hardMaxBytes: z.number(),
  }),
  auth: z.looseObject({
    mode: z.enum(['runner-preauth', 'provider-key']),
    providerKeyId: z.string().optional(),
  }),
}) satisfies z.ZodType<AdvertisedProvider>;

const unavailableModel = z.object({
  model: z.string(),
  needs: z.string(),
}) satisfies z.ZodType<UnavailableModel>;

/**
 * A list a runner advertises about itself, which only fills its owner's model
 * picker. An entry this server cannot read is left out, and a value that is not
 * a list counts as not advertised: neither may disconnect the runner.
 */
const advertisedList = <TSchema extends ZodTypeAny>(entry: TSchema) =>
  z
    .array(z.unknown())
    .transform((items) =>
      items.flatMap((item) => {
        const parsed = entry.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      }),
    )
    .optional()
    .catch(undefined);

const advertisement = {
  providers: advertisedList(advertisedProvider),
  activeBuiltins: advertisedList(z.string()),
  availableProviders: advertisedList(z.string()),
  unavailableModels: advertisedList(unavailableModel),
};

const REGISTER_FIELDS = 'Missing required fields: name, hostname, os';

export const registerRunnerBody = z.object({
  name: requiredText(REGISTER_FIELDS),
  hostname: requiredText(REGISTER_FIELDS),
  os: requiredText(REGISTER_FIELDS),
  workspace: optionalField(z.string()),
  publicMediaUrl: optionalField(z.string()),
  ...advertisement,
}) satisfies z.ZodType<RunnerRegisterRequest>;

const ENROLL_FIELDS = 'Missing required fields: hostname, os';

export const startEnrollmentBody = z.object({
  hostname: requiredText(ENROLL_FIELDS),
  os: requiredText(ENROLL_FIELDS),
}) satisfies z.ZodType<EnrollStartRequest>;

export const pollEnrollmentBody = z.object({
  pollToken: requiredText('Missing pollToken'),
}) satisfies z.ZodType<EnrollPollRequest>;

export const runnerHeartbeatBody = z.object({
  activeThreadIds: z.array(z.string()),
  ...advertisement,
}) satisfies z.ZodType<RunnerHeartbeatRequest>;

export const runnerTaskResultBody = z.object({
  taskId: requiredText('Missing taskId'),
  success: z.boolean(),
  data: z.unknown().optional(),
  error: optionalField(z.string()),
}) satisfies z.ZodType<RunnerTaskResultRequest>;

export type AssignRunnerProjectBody = z.output<typeof assignRunnerProjectBody>;
export type UpdateProjectRunnerSettingsBody = z.output<typeof updateProjectRunnerSettingsBody>;
