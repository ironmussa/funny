// fallow-ignore-file unused-file -- loaded by index.html from Vite's public dir, outside the module graph.
// Asks for the interface state that follows the user between browsers (grid,
// sidebar, appearance, panel sizes) while the page is still parsing, so the
// answer is usually there before the app's modules have loaded.
// `src/stores/ui-state-sync.ts` parses and applies it. A plain script (not
// inline): the CSP allows only same-origin scripts.
(function () {
  if (window.funnyUiStateRequest) return;
  window.funnyUiStateRequest = fetch('/api/trpc/uiState.get', { credentials: 'same-origin' })
    .then(function (res) {
      return res.ok ? res.json() : null;
    })
    .catch(function () {
      return null;
    });
})();
