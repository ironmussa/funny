import { useLayoutEffect, useRef } from 'react';

import { describeRenderCause, noteRenderCause } from '@/lib/render-cause';

/**
 * Notes which of `inputs` changed for this commit of `surface`, the id of the
 * `RenderProfiler` around the caller (`lib/render-cause.ts`). List what the
 * caller renders from, by a name that says where it comes from.
 */
export function useRenderCause<T extends object>(surface: string, inputs: T): void {
  const previous = useRef<T | null>(null);
  // Every commit, on purpose: each one has its own cause.
  useLayoutEffect(() => {
    noteRenderCause(surface, describeRenderCause(previous.current, inputs));
    previous.current = inputs;
  });
}
