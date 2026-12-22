/** The caller's thread sandboxes, for the `sandboxes` tRPC router. */

import { failure, type SandboxesPort } from '@funny/api';

import { listUserSandboxes } from '../../services/thread-sandboxes/sandbox-list.js';

export const sandboxesPort: SandboxesPort = {
  async list(userId) {
    return listUserSandboxes(userId).mapErr((message) => failure(500, message));
  },
};
