/** The zod schemas of the CDP messages and parameters the desktop relay reads. */
import { z } from 'zod';

import type { CdpJsonValue } from './types.js';

const cdpJsonValueSchema: z.ZodType<CdpJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(cdpJsonValueSchema),
    z.record(z.string(), cdpJsonValueSchema),
  ]),
);

export const cdpRequestSchema = z.object({
  id: z.number().int(),
  method: z.string().min(1),
  params: z.record(z.string(), cdpJsonValueSchema).optional(),
  sessionId: z.string().optional(),
});

export const targetIdParamsSchema = z.object({ targetId: z.string().optional() }).passthrough();
/** A screencast frame or its acknowledgement: `sessionId` is the frame's number. */
export const screencastFrameParamsSchema = z.object({ sessionId: z.number() }).passthrough();
export const sessionIdParamsSchema = z.object({ sessionId: z.string().optional() }).passthrough();
export const contextIdParamsSchema = z
  .object({ browserContextId: z.string().optional() })
  .passthrough();
export const createTargetParamsSchema = z
  .object({
    url: z.string().optional(),
    browserContextId: z.string().optional(),
  })
  .passthrough();
export const downloadBehaviorParamsSchema = z
  .object({
    behavior: z.string().optional(),
    downloadPath: z.string().optional(),
    eventsEnabled: z.boolean().optional(),
  })
  .passthrough();
export const cancelDownloadParamsSchema = z.object({ guid: z.string().min(1) }).passthrough();
export const setCookiesParamsSchema = z
  .object({
    browserContextId: z.string().optional(),
    cookies: z
      .array(
        z.object({
          name: z.string(),
          value: z.string(),
          url: z.string().optional(),
          domain: z.string().optional(),
          path: z.string().optional(),
          secure: z.boolean().optional(),
          httpOnly: z.boolean().optional(),
          expires: z.number().optional(),
          sameSite: z.string().optional(),
        }),
      )
      .optional(),
  })
  .passthrough();
