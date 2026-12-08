import { QueryObserver } from '@tanstack/query-core';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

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

/**
 * The whole output of a truncated tool call, fetched once `enabled`. Each
 * reader owns its observer (unlike `useDataQuery`'s shared ones, which keep
 * their last result for the session), so the text is released when the card
 * unmounts and the query's `gcTime` passes.
 */
export function useToolCallFullOutput(
  threadId: string | undefined,
  toolCallId: string | undefined,
  enabled: boolean,
): ToolCallFullOutput {
  const { queryClient } = useDataLayer();
  const options = {
    ...toolCallOutputQuery(threadId ?? '', toolCallId ?? ''),
    enabled: enabled && !!threadId && !!toolCallId,
    retry: false,
  };
  const [observer] = useState(() => new QueryObserver<string>(queryClient, options));
  useEffect(() => {
    observer.setOptions(options);
  });
  const subscribe = useCallback((onChange: () => void) => observer.subscribe(onChange), [observer]);
  const current = useCallback(() => observer.getCurrentResult(), [observer]);
  const result = useSyncExternalStore(subscribe, current, current);
  const retry = useCallback(() => void observer.refetch(), [observer]);
  return {
    output: result.data,
    loading: result.isFetching,
    failed: result.isError,
    retry,
  };
}
