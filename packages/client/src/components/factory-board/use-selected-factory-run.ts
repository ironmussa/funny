/**
 * The run whose detail panel is open, named by the view's `run` search
 * parameter so the panel can be linked (openspec factory-run-detail, D1). The
 * run is looked up among the listed runs on every render, so the panel follows
 * it; an id that is not listed (once the runs have loaded) clears the parameter.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

import type { FactoryQueueRun } from '@/lib/api/factory';

const PARAM = 'run';

export function useSelectedFactoryRun(runs: readonly FactoryQueueRun[] | undefined) {
  const [params, setParams] = useSearchParams();
  const selectedId = params.get(PARAM);
  const run = selectedId ? runs?.find((candidate) => candidate.id === selectedId) : undefined;

  // React Router gives a new setter on every navigation; going through a ref
  // keeps `select` the same, so opening a thread beside the board does not
  // build every card again.
  const setParamsRef = useRef(setParams);
  useLayoutEffect(() => {
    setParamsRef.current = setParams;
  }, [setParams]);
  const setSelected = useCallback(
    (id: string | null) =>
      setParamsRef.current(
        (current) => {
          const next = new URLSearchParams(current);
          if (id) next.set(PARAM, id);
          else next.delete(PARAM);
          return next;
        },
        { replace: true },
      ),
    [],
  );

  const missing = selectedId !== null && runs !== undefined && run === undefined;
  useEffect(() => {
    if (missing) setSelected(null);
  }, [missing, setSelected]);

  const select = useCallback(
    (selected: FactoryQueueRun) => setSelected(selected.id),
    [setSelected],
  );
  const close = useCallback(() => setSelected(null), [setSelected]);
  return { run, select, close };
}
