/**
 * The import specifiers of a source text, with their line: `from '…'`,
 * `import('…')` and side-effect `import '…'`, which covers `export … from`
 * and type-only imports.
 */
const IMPORT_RE = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;

export function importsOf(source: string): Array<{ spec: string; line: number }> {
  const found: Array<{ spec: string; line: number }> = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    found.push({ spec: m[1], line: source.slice(0, m.index).split('\n').length });
  }
  return found;
}
