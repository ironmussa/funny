import { QueryObserver } from '@tanstack/query-core';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { useDataLayer } from '../hooks';
import { toolCallOutputQuery } from './queries';

export interface ToolCallFullOutput {
  /** The whole output, once loaded. */
  output: string | undefined;
  loading: boolean;
  failed: boolean;
  /** Ask again after a failure. */
  retry: () => void;
}

const unsubscribed = () => {};

/**
 * The whole output of a truncated tool call, fetched once `enabled`. Every tool
 * card calls this, so nothing is created before that. Each reader owns its
 * observer (unlike `useDataQuery`'s shared ones, which keep their last result for
 * the session), so the text is released when the card unmounts and the query's
 * `gcTime` passes.
 */
export function useToolCallFullOutput(
  threadId: string | undefined,
  toolCallId: string | undefined,
  outputLength: number | undefined,
  enabled: boolean,
): ToolCallFullOutput {
  const { queryClient } = useDataLayer();
  const observer = useMemo(
    () =>
      enabled && threadId && toolCallId
        ? new QueryObserver<string>(queryClient, {
            ...toolCallOutputQuery(threadId, toolCallId, outputLength),
            retry: false,
          })
        : null,
    [enabled, threadId, toolCallId, outputLength, queryClient],
  );
  const subscribe = useCallback(
    (onChange: () => void) => observer?.subscribe(onChange) ?? unsubscribed,
    [observer],
  );
  const current = useCallback(() => observer?.getCurrentResult(), [observer]);
  const result = useSyncExternalStore(subscribe, current, current);
  const retry = useCallback(() => void observer?.refetch(), [observer]);
  return {
    output: result?.data,
    loading: result?.isFetching ?? false,
    failed: result?.isError ?? false,
    retry,
  };
}
