#!/usr/bin/env bun

// Entry compiled by `bun scripts/build-standalone.ts` into the standalone
// `funny` executable (one per OS / architecture, published on a `v*` tag by
// .github/workflows/release-binaries.yml).
//
// One executable plays both processes of the all-in-one app:
//   • by default it is the CLI (`bin/funny.js`): it starts the server in this
//     process and the local runner as a child,
//   • with FUNNY_STANDALONE_ROLE=runtime it is that runner child.
// The child is this same executable (`process.execPath`), since a compiled
// executable has no source files on disk to hand to `bun`.
//
// The files a compiled executable cannot embed (client bundle, proto
// descriptors, built-in flows) sit in `funny-assets/` beside it; the packages
// find them through `@funny/shared/lib/standalone-assets`, set here in memory
// (never as an environment variable, which agents would inherit).

import { dirname, join } from 'path';

import { setStandaloneAssetsDir } from '../../packages/shared/src/lib/standalone-assets.ts';

const ROLE_ENV = 'FUNNY_STANDALONE_ROLE';
const ASSETS_DIR_NAME = 'funny-assets';

setStandaloneAssetsDir(join(dirname(process.execPath), ASSETS_DIR_NAME));

const role = process.env[ROLE_ENV];
if (role === 'runtime') {
  delete process.env[ROLE_ENV];
  await import('../../packages/runtime/src/index.ts');
} else if (role === 'server') {
  delete process.env[ROLE_ENV];
  await import('../../packages/server/src/index.ts');
} else {
  Object.assign(globalThis, {
    funnyStandaloneHooks: {
      loadServer: () => import('../../packages/server/src/index.ts'),
      loadRuntime: () => import('../../packages/runtime/src/index.ts'),
      loadExtensionsLib: () => import('../../packages/server/src/lib/extensions.ts'),
      runtimeCommand: () => ({ cmd: [process.execPath], env: { [ROLE_ENV]: 'runtime' } }),
    },
  });
  await import('../../bin/funny.js');
}
