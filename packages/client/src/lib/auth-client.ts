import { usernameClient, adminClient, organizationClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

// Both the web client and the Electron desktop app load from the funny server's
// origin, so auth requests are always same-origin relative to `/api/auth`.
const authClientOptions = {
  baseURL: '',
  basePath: '/api/auth',
  plugins: [usernameClient(), adminClient(), organizationClient()],
};

// Explicit annotation: bun's isolated install places zod at a non-portable
// `.bun/zod@x/...` path, so tsc cannot name better-auth's zod-backed inferred
// client type during the build (TS2742). Naming it through the local options
// const keeps the type portable without dropping any plugin methods.
export const authClient: ReturnType<typeof createAuthClient<typeof authClientOptions>> =
  createAuthClient(authClientOptions);
