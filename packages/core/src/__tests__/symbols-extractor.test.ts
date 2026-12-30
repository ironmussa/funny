import { afterEach, describe, expect, test } from 'bun:test';
import { createRequire } from 'module';

describe('symbols extractor', () => {
  // First in the file: bun test runs each file with fresh modules (--isolate /
  // --parallel), so this is the extractor's first TS extraction.
  test('handles concurrent first-time TS extraction', async () => {
    const { extractSymbols } = await import('../symbols/index.js');

    const results = await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        extractSymbols(
          `export function extractConcurrent${index}() { return ${index}; }`,
          `src/concurrent-${index}.ts`,
        ),
      ),
    );

    const errors = results.filter((result) => result.isErr()).map((result) => result.error.message);
    expect(errors).toEqual([]);

    expect(
      results.map((result, index) => {
        if (result.isErr()) throw new Error(result.error.message);
        return result.value[0]?.name ?? `missing-${index}`;
      }),
    ).toEqual(Array.from({ length: 16 }, (_, index) => `extractConcurrent${index}`));
  });

  test('extracts exported and local symbols from TSX', async () => {
    const { extractSymbols } = await import('../symbols/index.js');

    const result = await extractSymbols(
      [
        'export function PromptEditor() {',
        '  return <div />;',
        '}',
        'const pendingCount = 1;',
        'export interface PromptEditorProps {',
        '  value: string;',
        '}',
      ].join('\n'),
      'src/PromptEditor.tsx',
    );

    expect(result.isOk()).toBe(true);
    if (result.isErr()) {
      throw new Error(result.error.message);
    }

    expect(result.value.map(({ kind, name }) => ({ kind, name }))).toEqual([
      { kind: 'function', name: 'PromptEditor' },
      { kind: 'variable', name: 'pendingCount' },
      { kind: 'interface', name: 'PromptEditorProps' },
    ]);
  });
});

/** A tree-sitter object: its address in WebAssembly memory, 0 once freed. */
interface NativeObject {
  0: number;
}

interface NativeParser extends NativeObject {
  setLanguage(language: unknown): void;
  parse(source: string): (NativeObject & { rootNode: unknown }) | null;
}

// The extractor's own copy of web-tree-sitter: both resolve it from core.
const ParserClass: { prototype: { initialize(this: NativeParser): void } } = createRequire(
  import.meta.url,
)('web-tree-sitter');

describe('symbols extractor memory', () => {
  let restore = () => {};
  afterEach(() => restore());

  /**
   * Records every parser and tree the extractor makes from here on.
   * `sabotage` may replace a new parser's methods. `initialize` is the one
   * method web-tree-sitter leaves replaceable, and every constructor calls it.
   */
  async function trackNativeObjects(sabotage?: (parser: NativeParser) => void) {
    const { extractSymbols } = await import('../symbols/index.js');
    // The first extraction loads the real `initialize`.
    expect((await extractSymbols('const warm = 1;', 'src/warm.ts')).isOk()).toBe(true);

    const parsers: NativeObject[] = [];
    const trees: NativeObject[] = [];
    const { prototype } = ParserClass;
    const initialize = prototype.initialize;
    const setInitialize = (value: typeof initialize) =>
      Object.defineProperty(prototype, 'initialize', { value, configurable: true });
    restore = () => {
      setInitialize(initialize);
      restore = () => {};
    };

    setInitialize(function (this: NativeParser) {
      initialize.call(this);
      parsers.push(this);
      const parse = this.parse.bind(this);
      replaceMethod(this, 'parse', (source) => {
        const tree = parse(source);
        if (tree) trees.push(tree);
        return tree;
      });
      sabotage?.(this);
    });

    return { extractSymbols, parsers, trees };
  }

  function replaceMethod<K extends 'parse' | 'setLanguage'>(
    parser: NativeParser,
    name: K,
    value: NativeParser[K],
  ) {
    Object.defineProperty(parser, name, { value, configurable: true });
  }

  const alive = (objects: NativeObject[]) => objects.filter((object) => object[0] !== 0).length;

  // Issue #887: no tree was ever freed, about 1 GB per index of this repository.
  test('frees every parser and tree of repeated extractions', async () => {
    const { extractSymbols, parsers, trees } = await trackNativeObjects();

    for (let i = 0; i < 20; i++) {
      const result = await extractSymbols('class Box {\n  open() {}\n}', 'src/box.ts');
      expect(result._unsafeUnwrap()).toEqual([
        { name: 'Box', kind: 'class', line: 1, endLine: 3, containerName: undefined },
        { name: 'open', kind: 'method', line: 2, endLine: 2, containerName: 'Box' },
      ]);
    }

    expect([parsers.length, trees.length]).toEqual([20, 20]);
    expect({ parsers: alive(parsers), trees: alive(trees) }).toEqual({ parsers: 0, trees: 0 });
  });

  test('frees the parser and the tree when walking the tree throws', async () => {
    const { extractSymbols, parsers, trees } = await trackNativeObjects((parser) => {
      const parse = parser.parse;
      replaceMethod(parser, 'parse', (source) => {
        const tree = parse(source);
        if (!tree) return tree;
        return Object.defineProperty(tree, 'rootNode', {
          get: () => {
            throw new Error('walk failed');
          },
        });
      });
    });

    const result = await extractSymbols('const a = 1;', 'src/a.ts');

    expect(result._unsafeUnwrapErr().message).toContain('walk failed');
    expect([parsers.length, trees.length]).toEqual([1, 1]);
    expect({ parsers: alive(parsers), trees: alive(trees) }).toEqual({ parsers: 0, trees: 0 });
  });

  test('frees the parser when there is no tree', async () => {
    const { extractSymbols, parsers } = await trackNativeObjects((parser) =>
      replaceMethod(parser, 'parse', () => null),
    );

    const result = await extractSymbols('const a = 1;', 'src/a.ts');

    expect(result._unsafeUnwrap()).toEqual([]);
    expect([parsers.length, alive(parsers)]).toEqual([1, 0]);
  });

  test.each(['setLanguage', 'parse'] as const)(
    'frees the parser when %s throws',
    async (method) => {
      const { extractSymbols, parsers } = await trackNativeObjects((parser) =>
        replaceMethod(parser, method, () => {
          throw new Error(`${method} failed`);
        }),
      );

      const result = await extractSymbols('const a = 1;', 'src/a.ts');

      expect(result._unsafeUnwrapErr().message).toContain(`${method} failed`);
      expect([parsers.length, alive(parsers)]).toEqual([1, 0]);
    },
  );
});
