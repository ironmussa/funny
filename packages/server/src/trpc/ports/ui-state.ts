/**
 * The caller's interface state that follows them between browsers, for the
 * `uiState` tRPC router. Every method acts on the caller's own rows.
 */

import { failure, type UiStatePort } from '@funny/api';

import { getUiState, patchUiState, type UiStateError } from '../../services/ui-state.js';

const toFailure = (error: UiStateError) =>
  failure(error.type === 'too-many-keys' ? 400 : 500, error.message);

export const uiStatePort: UiStatePort = {
  async get(userId) {
    return getUiState(userId)
      .map((entries) => ({ entries }))
      .mapErr(toFailure);
  },

  async patch(userId, data) {
    return patchUiState(userId, { set: data.set ?? {}, remove: data.remove ?? [] })
      .map(() => ({ ok: true as const }))
      .mapErr(toFailure);
  },
};
