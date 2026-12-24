import gdp from '@gdp-ts/core/lint/oxlint';

// Vendored anti-slop rules (tools/oxlint/anti-slop, see its UPSTREAM.md) and
// @shadcn/lint (design-system rules, client only). A rule is 'error' once the
// repo has no findings left for it; the others stay 'warn' until their cleanup
// lands, and move to ERROR_* then.
const ANTI_SLOP_ERROR = [
  'no-array-filter-map',
  'no-chained-type-assertions',
  'no-conditional-empty-object-spread',
  'no-known-value-widening',
  'no-object-parameters',
  'no-reduce-accumulator-copy',
  'no-reflect-apply',
  'no-reflect-get',
  'no-runtime-typeof',
  'no-shape-in-symbol-names',
  'no-unknown-parameters',
  'no-unknown-returns',
  'no-unknown-type-aliases',
  'no-unsafe-dictionary-type',
  'no-widen-then-assert',
  'require-safety-comment-for-type-assertion',
];
// Off on purpose: the formatter (bun fmt) owns blank lines (require-readable-spacing), and the
// tests mock modules with vi.mock by design (no-module-mocking).
const ANTI_SLOP_OFF = ['require-readable-spacing', 'no-module-mocking'];
const ANTI_SLOP_EFFECT_ERROR = [
  'no-manual-effect-error-tag',
  'no-manual-tag-comparison',
  'no-manual-tagged-construction',
  'no-service-constructor-imports',
  'prefer-effect-match',
];
const ANTI_SLOP_EFFECT_WARN: string[] = [];
const SHADCN_ERROR = [
  'no-inline-styles',
  'no-raw-colors',
  'no-restyle',
  'no-unknown-classes',
  'require-static-classes',
];
// Off: the font-size rule in CLAUDE.md requires arbitrary values such as
// `text-[length:var(--diff-font-size)]`.
const SHADCN_OFF = ['no-arbitrary-values'];
// Telemetry rules, vendored from Abbacchio's instrument-with-abbacchio skill
// (tools/oxlint/abbacchio; `self-test.ts` there checks them).
const ABBACCHIO_ERROR = [
  'end-started-span',
  'log-caught-error',
  'metric-needs-unit',
  'no-unbounded-metric-attribute',
];
// 104 findings when it was added; error once they are gone.
const ABBACCHIO_WARN = ['no-values-in-log-message'];
const severity = (prefix: string, rules: string[], level: 'warn' | 'error') =>
  Object.fromEntries(rules.map((rule) => [`${prefix}/${rule}`, level]));

const existing = {
  categories: {
    correctness: 'error',
    suspicious: 'warn',
    perf: 'warn',
    pedantic: 'off',
    style: 'off',
    nursery: 'off',
  },
  plugins: ['typescript', 'react', 'import', 'oxc'],
  jsPlugins: [
    'eslint-plugin-zod',
    { name: 'anti-slop', specifier: './tools/oxlint/anti-slop/index.ts' },
    { name: 'anti-slop-effect', specifier: './tools/oxlint/anti-slop/effect/index.ts' },
    '@shadcn/lint',
    { name: 'abbacchio', specifier: './tools/oxlint/abbacchio/index.ts' },
  ],
  rules: {
    'oxc/no-accumulating-spread': 'error',
    ...severity('anti-slop', ANTI_SLOP_ERROR, 'error'),
    // A `typeof` inside a `value is T` guard is the decoder the rule asks for.
    'anti-slop/no-runtime-typeof': ['error', { allowInTypeGuards: true }],
    ...severity('anti-slop', ANTI_SLOP_OFF, 'off'),
    ...severity('anti-slop-effect', ANTI_SLOP_EFFECT_ERROR, 'error'),
    ...severity('anti-slop-effect', ANTI_SLOP_EFFECT_WARN, 'warn'),
    ...severity('abbacchio', ABBACCHIO_ERROR, 'error'),
    ...severity('abbacchio', ABBACCHIO_WARN, 'warn'),
    'react/react-in-jsx-scope': 'off',
    'react/capitalized-calls': 'error',
    'react/error-boundaries': 'error',
    // Off: it reports every dependency an effect does not read, and this
    // codebase lists values on purpose so an effect re-runs when they change
    // (a nonce, a thread id, the content). The rule takes no option to report
    // only missing dependencies; react-hooks/exhaustive-deps covers those,
    // except a missing plain function, which only this rule reported.
    'react/exhaustive-effect-dependencies': 'off',
    'react/globals': 'error',
    'react/hooks': 'error',
    'react/immutability': 'error',
    // Only reports that React Compiler skips a component using TanStack
    // Virtual's useVirtualizer; nothing to fix without changing the library.
    'react/incompatible-library': 'off',
    'react/invariant': 'error',
    'react/memo-dependencies': 'error',
    'react/no-deriving-state-in-effects': 'error',
    'react/preserve-manual-memoization': 'error',
    'react/purity': 'error',
    'react/refs': 'error',
    'react/rule-suppression': 'error',
    'react/set-state-in-effect': 'error',
    'react/set-state-in-render': 'error',
    'react/static-components': 'error',
    'react/syntax': 'error',
    'react/todo': 'error',
    'react/unsupported-syntax': 'error',
    'react/use-memo': 'error',
    'react/void-use-memo': 'error',
    'no-unused-vars': 'error',
    'no-shadow': 'off',
    'no-await-in-loop': 'off',
    'no-constant-condition': 'warn',
    'no-constant-binary-expression': 'warn',
    'react-hooks/exhaustive-deps': 'error',
    // Written for Express, whose router drops a rejected promise. Hono awaits
    // its handlers and middleware (a middleware must be async to await next()).
    'oxc/no-async-endpoint-handlers': 'off',
    // 'suspicious' rules the repo is clean of, so a new finding fails.
    'no-unexpected-multiline': 'error',
    'typescript/no-extraneous-class': 'error',
    'react/no-object-type-as-default-prop': 'error',
    // Bun 1.4.6 hoists vi.mock above imports and top-level variables (1.4.4 does
    // not), so the same test would mean two things. mock.module is never hoisted.
    'no-restricted-properties': [
      'error',
      {
        object: 'vi',
        property: 'mock',
        message:
          "Use mock.module from 'bun:test': vi.mock is hoisted from Bun 1.4.6 only (docs/guides/bun-test.md).",
      },
    ],
    // Only names we do not choose are allowed; our own private members use `#x`
    // or a plain name instead of a leading underscore.
    'no-underscore-dangle': [
      'error',
      {
        allow: [
          // neverthrow's test-only unwrappers.
          '_unsafeUnwrap',
          '_unsafeUnwrapErr',
          // Node host globals.
          '__dirname',
          '__filename',
          // Framework internals the browser annotator reads to name components.
          '__vue__',
          '__vueParentComponent',
          '__vue_app__',
          '__VUE__',
          '__name',
          '__ngContext__',
          '__svelte_meta',
          '__NUXT__',
          '__NEXT_DATA__',
          '_reactRootContainer',
          // xterm.js private internals patched in terminal/xterm-utils.ts.
          '_core',
          '_renderService',
          '_isPaused',
          '_handleIntersectionChange',
          // MCP protocol metadata field.
          '_meta',
          // Build-time defines (Vite `define`, Bun `--define`).
          '__BUILD_INFO__',
          '__PREVIEW_MODE__',
          // Deliberate globalThis / window keys. They must not collide with page
          // or library names, and several are contracts: console APIs documented
          // for users (__funnyLog, __funnyMemory), keys a restarted process reads
          // back (__funnyActiveAgentSnapshot, __bunServer), the plugin import-map
          // shims in client/public/vendor (__FUNNY_*), the page scripts injected
          // by the runner browser and the extension, and e2e/benchmark probes.
          '__funnyActiveAgents',
          '__funnyActiveAgentSnapshot',
          '__funnyIdleReaperSchedule',
          '__funnyAudio',
          '__funnyMemory',
          '__funnyLog',
          '__funnyAnnotatorActive',
          '__funnyBridgeInjected',
          '__funnyBridgeLoaded',
          '__paletteOpenTs',
          '__bunServer',
          '__bunCleanup',
          '__FUNNY_HOST__',
          '__FUNNY_PLUGIN_SDK__',
          '__FUNNY_REACT__',
          '__FUNNY_REACT_DOM__',
          '__FUNNY_REACT_JSX_RUNTIME__',
          '__FUNNY_MARKDOWN_WASM_BENCHMARK__',
          '__playwright_ws_instances',
          '__testKitProbe',
          // Names set by others: Vue 2's component options, tRPC's router
          // definition, the tool name some ACP agents send, and the wire field
          // a Socket.IO client without acks uses to get its reply.
          '_componentTag',
          '_def',
          '_toolName',
          '_TOOLNAME',
          '_requestId',
        ],
      },
    ],
    'oxc/no-map-spread': 'off',
    'import/no-unassigned-import': 'off',
    'import/no-named-as-default': 'off',
    'import/no-named-as-default-member': 'off',
    'react/no-array-index-key': 'off',
    'no-new': 'off',
    'react/iframe-missing-sandbox': 'off',
    'no-unmodified-loop-condition': 'off',
    'zod/no-any-schema': 'error',
    'zod/no-coerce-boolean': 'error',
    'zod/no-duplicate-schema-methods': 'error',
    'zod/no-empty-custom-schema': 'error',
    'zod/no-optional-and-default-together': 'error',
    'zod/no-throw-in-refine': 'error',
    'zod/no-transform-in-record-key': 'error',
    'max-lines': [
      'error',
      {
        max: 800,
        skipBlankLines: true,
        skipComments: true,
      },
    ],
    'max-lines-per-function': [
      'error',
      {
        max: 250,
        skipBlankLines: true,
        skipComments: true,
        IIFEs: true,
      },
    ],
  },
  overrides: [
    {
      // Tests start spans and record metrics to look at them, not to send them.
      files: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
      rules: severity('abbacchio', [...ABBACCHIO_ERROR, ...ABBACCHIO_WARN], 'off'),
    },
    {
      files: ['packages/client/src/**/*.{ts,tsx}'],
      rules: {
        ...severity('shadcn', SHADCN_ERROR, 'error'),
        ...severity('shadcn', SHADCN_OFF, 'off'),
        // Marker classes with no styles of their own: dockview's right-pane
        // tabs and the PR detail conversation, which an inline <style> targets.
        // An empty `@utility` would declare them, but it breaks the Tailwind build.
        // Layout classes (flex-1, shrink-0, w-full, margins) place a component in its
        // parent and do not restyle it, which is the baseline @shadcn/lint documents.
        'shadcn/no-restyle': [
          'error',
          {
            allow: ['layout'],
            contracts: [
              // A text helper that only marks the matches: the text it wraps takes
              // the size, weight and color of wherever it is shown.
              { pattern: '^HighlightText$', allow: ['layout', 'typography', 'color'] },
            ],
          },
        ],
        'shadcn/no-unknown-classes': [
          'error',
          { allow: ['dv-funny-right-tab', 'pr-detail-conversation'] },
        ],
        // React 19.2.7 does not update an effect event inside a memo() or
        // forwardRef component, so it reads the previous render there.
        'no-restricted-syntax': [
          'error',
          {
            selector:
              "ImportSpecifier[imported.name='useEffectEvent'], MemberExpression[property.name='useEffectEvent']",
            message: 'Use useStableCallback from @/hooks/use-stable-callback instead.',
          },
        ],
      },
    },
    {
      // The shadcn/ui primitives themselves define the component styles.
      files: ['packages/client/src/components/ui/**'],
      rules: severity('shadcn', [...SHADCN_ERROR, ...SHADCN_OFF], 'off'),
    },
    {
      files: ['**/__tests__/**', '**/*.test.*', '**/*.spec.*', 'packages/test-kit/**'],
      rules: {
        // Tests cast fixtures and mocks to the type under test on purpose; a
        // `SAFETY:` note on each cast says nothing the test does not already show.
        // Production code keeps the rule.
        'anti-slop/require-safety-comment-for-type-assertion': 'off',
        // These rules ask for external input to be parsed at its I/O boundary. A
        // test has none: it builds loose fixtures and mocks and asserts on values
        // directly (`typeof` in an expect, `Record<string, unknown>` payloads).
        'anti-slop/no-unsafe-dictionary-type': 'off',
        'anti-slop/no-runtime-typeof': 'off',
        'anti-slop/no-unknown-parameters': 'off',
        'anti-slop/no-unknown-returns': 'off',
        'anti-slop/no-known-value-widening': 'off',
        'no-constant-condition': 'off',
        'no-constant-binary-expression': 'off',
        'max-lines': 'off',
        'max-lines-per-function': 'off',
      },
    },
    {
      // evflow event models are declarative specs: one builder whose commands,
      // events and slices reference each other as locals, so their length is
      // the size of the modelled domain, not of a function to split.
      files: ['packages/evflow/models/**/*.model.ts'],
      rules: {
        'max-lines': 'off',
        'max-lines-per-function': 'off',
      },
    },
    {
      // tla-ts formal models use module-level state variables inspected in traces.
      files: ['formal/**/*.tla.ts'],
      rules: {
        'no-unused-vars': 'off',
      },
    },
    {
      // Vendored napi-rs WASI glue (see its THIRD_PARTY.md): not ours to edit.
      files: ['packages/client/vendor/satteri-wasm32-wasi/**'],
      rules: {
        'no-eval': 'off',
        'no-underscore-dangle': 'off',
        'no-unused-vars': 'off',
      },
    },
  ],
  // packages/evflow/plugin/bundle.cjs is `bun build` output (evflow `build:plugin`).
  ignorePatterns: [
    'dist/',
    'node_modules/',
    '.funny-worktrees/',
    'packages/evflow/plugin/bundle.cjs',
    // Agent tooling (skills, hooks) and the vendored anti-slop plugin.
    '.cursor/**',
    '.claude/**',
    '.codex/**',
    'tools/oxlint/anti-slop/**',
    'tools/oxlint/abbacchio/**',
  ],
  settings: {
    react: {
      version: '19',
    },
    shadcn: {
      ui: '@/components/ui',
    },
  },
};

const proofs = [
  'packages/server/src/modules/threads/domain/proofs/thread-owned-by.ts',
  'packages/server/src/services/runner-access/runner-for.ts',
];
const preset = gdp({
  proofs,
  proofImports: [
    '(^|/)proofs(/|$)',
    '(^|/)modules/threads(/index(\\.[cm]?[jt]s)?)?$',
    '(^|/)services/runner-access(/|$)',
  ],
});

export default {
  ...existing,
  jsPlugins: [...existing.jsPlugins, ...preset.jsPlugins],
  overrides: [
    ...existing.overrides,
    ...preset.overrides,
    {
      files: [
        'packages/server/src/modules/threads/domain/fork-input.ts',
        'packages/server/src/modules/threads/application/fork-thread.ts',
        'packages/server/src/services/runner-access/authorized-runner-requests.ts',
        'packages/server/src/services/runner-access/index.ts',
      ],
      rules: { 'gdp-ts/no-type-assertion': 'error', 'gdp-ts/no-any': 'error' },
    },
  ],
};
