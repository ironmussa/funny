// Wires Monaco to use locally-bundled ESM + Web Workers instead of the CDN
// AMD loader, which calls `new Function(...)` and trips the strict CSP
// (`script-src 'self'` with no `'unsafe-eval'`). Importing this module for its
// side effects MUST happen before any `<Editor />` from `@monaco-editor/react`
// mounts.
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
// Vite's `?worker` query rewrites these imports to default-exporting worker
// constructors at build time. eslint-plugin-import's resolver can't see through
// the query string, so disable `import/default` for this block only.
/* eslint-disable import/default */
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
/* eslint-enable import/default */

import { trackWorker } from './worker-diagnostics';

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

// Every Monaco worker is created here, which makes this the one place that can
// account for them. Their heaps are invisible to `performance.memory`, so the
// memory profiler relies on these counts — see lib/worker-diagnostics.ts.
self.MonacoEnvironment = {
  getWorker(_workerId, label) {
    switch (label) {
      case 'json':
        return trackWorker('monaco:json', new jsonWorker());
      case 'css':
      case 'scss':
      case 'less':
        return trackWorker('monaco:css', new cssWorker());
      case 'html':
      case 'handlebars':
      case 'razor':
        return trackWorker('monaco:html', new htmlWorker());
      case 'typescript':
      case 'javascript':
        return trackWorker('monaco:typescript', new tsWorker());
      default:
        return trackWorker('monaco:editor', new editorWorker());
    }
  },
};

loader.config({ monaco });

// Monaco measures character widths once per font family and keeps them. When a
// chosen font finishes downloading after an editor measured the fallback, the
// cursor and selection drift from the text; re-measure on every font load.
if (typeof document !== 'undefined' && document.fonts) {
  document.fonts.addEventListener('loadingdone', () => monaco.editor.remeasureFonts());
}
