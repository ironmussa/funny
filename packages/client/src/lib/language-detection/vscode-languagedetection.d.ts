/** The CPU backend chunk of `@vscode/vscode-languagedetection`'s webpack bundle (no types shipped). */
declare module '@vscode/vscode-languagedetection/dist/lib/979.js' {
  /** Handed back to the bundle's own loader as is; its modules are never read here. */
  export interface WebpackChunk {
    readonly id: number;
    readonly ids: readonly number[];
  }
  const chunk: WebpackChunk;
  export default chunk;
}
