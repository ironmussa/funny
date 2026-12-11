/**
 * Stand-in for an export a test's `mock.module` does not use.
 *
 * Bun's `mock.module` replaces a module for the whole test process, not just the file
 * that calls it. A mock that leaves out one of the real module's exports therefore
 * breaks every later test file that imports that name ("Export named … not found").
 * A mock lists every export of the real module; the ones the test does not use are
 * this no-op.
 */
export function unmockedExport(): undefined {
  return undefined;
}
