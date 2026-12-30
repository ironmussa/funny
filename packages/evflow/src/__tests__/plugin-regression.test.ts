// The two faults of issue #871, on real source parsed with the installed
// TypeScript. plugin-diagnostics.test.ts covers every property through a full
// language service, which TypeScript 7 does not have.
import { afterAll, describe, expect, test } from 'bun:test';

import * as ast from 'typescript/ast';
import { API } from 'typescript/async';

import committedInit from '../../plugin/index.cjs';
import { init as sourceInit } from '../plugin/index.js';

const FILE = '/model.ts';
const ERROR = 1;
const WARNING = 0;

const api = new API();
afterAll(() => api.close());

/** The compiler functions the plugin calls, on TypeScript 7's syntax tree. */
const compiler = {
  ...ast,
  forEachChild: (node: ast.Node, visit: (child: ast.Node) => void) => node.forEachChild(visit),
  DiagnosticCategory: { Error: ERROR, Warning: WARNING },
};

/** What a plugin adds to a file the compiler has nothing to say about. */
async function diagnosticsOf(init: typeof sourceInit, statement: string) {
  const { sourceFile } = await api.createSourceFile(
    FILE,
    `system.command('ACommand', {});
     system.event('AnEvent', {});
     ${statement}`,
  );
  const program = { getSourceFile: () => sourceFile, getSourceFiles: () => [sourceFile] };
  const plugin = init({ typescript: compiler }).create({
    languageService: { getSemanticDiagnostics: () => [], getProgram: () => program },
    project: { projectService: { logger: { info: () => {} } } },
  });
  return plugin
    .getSemanticDiagnostics(FILE)
    .map(({ messageText, category, code }) => ({ messageText, category, code }));
}

describe('the committed plugin', () => {
  test.each([
    [`system.aggregate('A', { handles: ['Missing'] });`, 'Unknown command "Missing"'],
    [`system.screen('S', { displays: ['Missing'] });`, 'Unknown read model "Missing"'],
    [`system.external('E', { receives: ['Missing'] });`, 'Unknown command "Missing"'],
    [`system.saga('P', { on: ['Missing'] });`, 'Unknown event "Missing"'],
  ])('checks %s', async (statement, messageText) => {
    expect(await diagnosticsOf(committedInit, statement)).toEqual([
      { messageText, category: ERROR, code: 20001 },
    ]);
  });
});

test('a slice message uses the right article for the expected kind', async () => {
  expect(await diagnosticsOf(sourceInit, `system.slice('S', { events: ['ACommand'] });`)).toEqual([
    {
      messageText: '"ACommand" is a command, expected an event',
      category: WARNING,
      code: 20002,
    },
  ]);
});
