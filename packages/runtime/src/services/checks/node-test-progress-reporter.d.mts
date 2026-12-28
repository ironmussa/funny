// Types for the plain-JS reporter (it runs inside a project's own node, so it
// cannot be TypeScript the project would have to compile).

export const TEST_EVENT_PREFIX: string;

/** The fields the reporter reads of a `TestsStream` event; which ones it has depends on `type`. */
interface NodeTestEvent {
  type: string;
  data: {
    name?: string;
    nesting?: number;
    file?: string;
    entryFile?: string;
    line?: number;
    message?: string;
    skip?: string | boolean;
    todo?: string | boolean;
    details?: { type?: string; duration_ms?: number; error?: Error };
  };
}

export default function progressReporter(
  source: AsyncIterable<NodeTestEvent>,
): AsyncGenerator<string, void>;
