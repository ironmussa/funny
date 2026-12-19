/**
 * Preloaded by `bun test` (bunfig.toml): resolves Vite's asset query imports
 * (`./x.js?url`, `y?worker`, `z.css?inline`), which bun would otherwise load as
 * plain modules without a default export. A `?url` import becomes its path, a
 * `?worker` one a do-nothing class, and an `?inline` or `?raw` one the file's
 * text, as Vite gives it (`BoardCanvas` scopes the canvas theme's text; without
 * this it was not a string on CI and the module failed to load).
 */

interface PluginBuild {
  onResolve(o: { filter: RegExp }, cb: (args: { path: string; importer: string }) => unknown): void;
  onLoad(o: { filter: RegExp; namespace: string }, cb: (args: { path: string }) => unknown): void;
  // (No import here: this file must stay a script, its `Bun` declaration global.)
}
// The client's tsconfig has no Bun globals; this file only runs under bun test.
interface BunPluginHost {
  plugin(p: { name: string; setup(build: PluginBuild): void }): void;
  /** The test file running now (`setup.ts` checks each file has its own global). */
  readonly main: string;
  resolveSync(specifier: string, from: string): string;
  file(path: string): { text(): Promise<string> };
}
declare const Bun: BunPluginHost;

Bun.plugin({
  name: 'vite-query-imports',
  setup(build) {
    build.onResolve({ filter: /\?(url|worker)$/ }, (args) => ({
      path: args.path,
      namespace: 'vite-query',
    }));
    build.onResolve({ filter: /\?(inline|raw)$/ }, (args) => ({
      path: Bun.resolveSync(
        args.path.replace(/\?(inline|raw)$/, ''),
        args.importer.slice(0, args.importer.lastIndexOf('/')),
      ),
      namespace: 'vite-text',
    }));
    build.onLoad({ filter: /.*/, namespace: 'vite-text' }, async (args) => ({
      contents: `export default ${JSON.stringify(await Bun.file(args.path).text())};`,
      loader: 'js',
    }));
    build.onLoad({ filter: /.*/, namespace: 'vite-query' }, (args) =>
      args.path.endsWith('?worker')
        ? { contents: 'export default class FakeWorker {}', loader: 'js' }
        : { contents: `export default ${JSON.stringify(args.path)};`, loader: 'js' },
    );
  },
});
