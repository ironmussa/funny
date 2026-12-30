import ts from 'typescript-classic/lib/tsserverlibrary';

import type { init as pluginInit } from '../../plugin/index.js';

const FILE = '/model.ts';

/** One element of each kind, so a test can name the right one or a wrong one. */
const ELEMENTS = `
  const system = new EventModel('Shop');
  system.command('ACommand', {});
  system.event('AnEvent', {});
  system.readModel('AReadModel', {});
  system.automation('AnAutomation', {});
  system.aggregate('AnAggregate', {});
  system.screen('AScreen', {});
  system.external('AnExternal', {});
  system.saga('ASaga', {});
`;

/** What the plugin adds to an editor's diagnostics for `statement`. */
export function evflowDiagnostics(init: typeof pluginInit, statement: string) {
  const source = ELEMENTS + statement;
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => ({ noLib: true, noResolve: true, types: [] }),
    getScriptFileNames: () => [FILE],
    getScriptVersion: () => '1',
    getScriptSnapshot: (name) => (name === FILE ? ts.ScriptSnapshot.fromString(source) : undefined),
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => 'lib.d.ts',
    fileExists: (name) => name === FILE,
    readFile: (name) => (name === FILE ? source : undefined),
  };
  // SAFETY: the plugin reads only the language service and the project's logger
  const info = {
    languageService: ts.createLanguageService(host),
    project: { projectService: { logger: { info: (_message: string) => {} } } },
  } as ts.server.PluginCreateInfo;

  return init({ typescript: ts })
    .create(info)
    .getSemanticDiagnostics(FILE)
    .filter((diagnostic) => diagnostic.source === 'evflow')
    .map(({ messageText, category, code, start = 0, length = 0 }) => ({
      message: messageText,
      severity: ts.DiagnosticCategory[category],
      code,
      at: source.slice(start, start + length),
    }));
}
