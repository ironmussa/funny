import { z } from 'zod';

import type { CdpPayload, RelayTab } from './types.js';

const audioMutedParamsSchema = z.object({ muted: z.boolean() });

/**
 * funny's own page commands, for what CDP cannot do to one tab. Null when
 * `method` is not one of them, so it is sent to the page as CDP.
 */
export function runFunnyCommand(
  tab: RelayTab,
  method: string,
  params: CdpPayload | undefined,
): CdpPayload | null {
  if (method !== 'Funny.setAudioMuted') return null;
  tab.setAudioMuted(audioMutedParamsSchema.parse(params).muted);
  return {};
}
