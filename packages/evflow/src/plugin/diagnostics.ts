import type ts from 'typescript/lib/tsserverlibrary';

import {
  isEvflowMethodCall,
  getMethodName,
  getOptionsArg,
  getStringProperty,
  getStringOrArrayProperty,
  getProperty,
  getStringArrayElements,
  parseSequenceString,
} from './ast-utils.js';
import type { RegisteredElement } from './registry.js';

const EVFLOW_ERROR_BASE = 20000;

type ReadNames = (
  ts: typeof import('typescript/lib/tsserverlibrary'),
  opts: ts.ObjectLiteralExpression,
  propName: string,
) => ts.StringLiteral[];

/** Reads `prop: 'X'` only. */
const readString: ReadNames = (ts, opts, propName) => {
  const str = getStringProperty(ts, opts, propName);
  return str ? [str] : [];
};

/** Reads `prop: ['X', 'Y']` only. */
const readArray: ReadNames = (ts, opts, propName) => {
  const prop = getProperty(ts, opts, propName);
  return prop ? getStringArrayElements(ts, prop.initializer) : [];
};

/** A property whose strings must name elements of one kind. */
interface ReferenceCheck {
  prop: string;
  kind: string;
  /** Severity of a name of another kind; an unknown name is always an error. */
  wrongKind: 'Error' | 'Warning';
  read: ReadNames;
  /** What the unknown-name message calls the element, when it is not `kind`. */
  unknownAs?: string;
}

function sliceList(prop: string, kind: string): ReferenceCheck {
  return { prop, kind, wrongKind: 'Warning', read: readArray, unknownAs: 'element' };
}

const TRIGGERS: ReferenceCheck = {
  prop: 'triggers',
  kind: 'command',
  wrongKind: 'Warning',
  read: getStringOrArrayProperty,
};

/** The properties that name other elements, by builder method. */
const REFERENCE_CHECKS = new Map<string, readonly ReferenceCheck[]>([
  ['readModel', [{ prop: 'from', kind: 'event', wrongKind: 'Error', read: readArray }]],
  ['automation', [{ prop: 'on', kind: 'event', wrongKind: 'Error', read: readString }, TRIGGERS]],
  [
    'aggregate',
    [
      { prop: 'handles', kind: 'command', wrongKind: 'Error', read: readArray },
      { prop: 'emits', kind: 'event', wrongKind: 'Error', read: readArray },
    ],
  ],
  [
    'screen',
    [
      {
        prop: 'displays',
        kind: 'readModel',
        wrongKind: 'Error',
        read: readArray,
        unknownAs: 'read model',
      },
      TRIGGERS,
    ],
  ],
  [
    'external',
    [
      { prop: 'receives', kind: 'command', wrongKind: 'Warning', read: readArray },
      { prop: 'emits', kind: 'event', wrongKind: 'Warning', read: readArray },
    ],
  ],
  ['saga', [{ prop: 'on', kind: 'event', wrongKind: 'Error', read: readArray }, TRIGGERS]],
  [
    'slice',
    [
      sliceList('commands', 'command'),
      sliceList('events', 'event'),
      sliceList('readModels', 'readModel'),
      sliceList('automations', 'automation'),
      sliceList('aggregates', 'aggregate'),
      sliceList('screens', 'screen'),
      sliceList('externals', 'external'),
      sliceList('sagas', 'saga'),
    ],
  ],
]);

/**
 * Produce evflow-specific diagnostics for a source file.
 *
 * Validates that the string references of `REFERENCE_CHECKS` and the steps of
 * sequence strings point to elements that actually exist in the registry.
 */
export function getEvflowDiagnostics(
  ts: typeof import('typescript/lib/tsserverlibrary'),
  sourceFile: ts.SourceFile,
  registry: Map<string, RegisteredElement>,
): ts.Diagnostic[] {
  const diagnostics: ts.Diagnostic[] = [];

  function visit(node: ts.Node): void {
    if (!isEvflowMethodCall(ts, node)) {
      ts.forEachChild(node, visit);
      return;
    }

    const call = node;
    const method = getMethodName(ts, call);
    if (!method) {
      ts.forEachChild(node, visit);
      return;
    }

    if (method === 'sequence') {
      checkSequence(ts, call, sourceFile, registry, diagnostics);
    }
    for (const check of REFERENCE_CHECKS.get(method) ?? []) {
      checkReferences(ts, call, sourceFile, registry, diagnostics, check);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return diagnostics;
}

/** Report each name in `check.prop` that is not a registered element of `check.kind`. */
function checkReferences(
  ts: typeof import('typescript/lib/tsserverlibrary'),
  call: ts.CallExpression,
  sourceFile: ts.SourceFile,
  registry: Map<string, RegisteredElement>,
  diagnostics: ts.Diagnostic[],
  check: ReferenceCheck,
): void {
  const opts = getOptionsArg(ts, call);
  if (!opts) return;

  for (const str of check.read(ts, opts, check.prop)) {
    const el = registry.get(str.text);
    if (!el) {
      const message = `Unknown ${check.unknownAs ?? check.kind} "${str.text}"`;
      diagnostics.push(makeDiag(ts, sourceFile, str, message, ts.DiagnosticCategory.Error));
    } else if (el.kind !== check.kind) {
      const message = `"${str.text}" is a ${el.kind}, expected ${withArticle(check.kind)}`;
      const category = ts.DiagnosticCategory[check.wrongKind];
      diagnostics.push(makeDiag(ts, sourceFile, str, message, category));
    }
  }
}

function withArticle(kind: string): string {
  return `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`;
}

/** Validate sequence('name', 'A -> B -> C') */
function checkSequence(
  ts: typeof import('typescript/lib/tsserverlibrary'),
  call: ts.CallExpression,
  sourceFile: ts.SourceFile,
  registry: Map<string, RegisteredElement>,
  diagnostics: ts.Diagnostic[],
): void {
  const secondArg = call.arguments[1];
  if (!secondArg || !ts.isStringLiteral(secondArg)) return;

  const steps = parseSequenceString(secondArg.text, secondArg.getStart(sourceFile));
  for (const step of steps) {
    if (!registry.has(step.name)) {
      diagnostics.push({
        file: sourceFile,
        start: step.start,
        length: step.length,
        messageText: `Unknown element "${step.name}" in sequence`,
        category: ts.DiagnosticCategory.Error,
        code: EVFLOW_ERROR_BASE + 4,
        source: 'evflow',
      });
    }
  }
}

function makeDiag(
  ts: typeof import('typescript/lib/tsserverlibrary'),
  sourceFile: ts.SourceFile,
  node: ts.Node,
  message: string,
  category: ts.DiagnosticCategory,
): ts.Diagnostic {
  return {
    file: sourceFile,
    start: node.getStart(sourceFile),
    length: node.getWidth(sourceFile),
    messageText: message,
    category,
    code: EVFLOW_ERROR_BASE + (category === ts.DiagnosticCategory.Error ? 1 : 2),
    source: 'evflow',
  };
}
