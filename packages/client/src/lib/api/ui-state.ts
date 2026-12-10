import type { UiStatePatchBody } from '@funny/shared/contracts/ui-state';

import { trpc, trpcCall } from './_trpc';

const procedures = trpc.uiState;

/** The caller's interface state that follows them between browsers. */
export const uiStateApi = {
  getUiState: () => trpcCall(() => procedures.get.query()),
  patchUiState: (data: UiStatePatchBody) => trpcCall(() => procedures.patch.mutate(data)),
};
