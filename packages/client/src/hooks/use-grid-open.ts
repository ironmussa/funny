import { useLocation } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';

/**
 * Whether the grid view is shown. The URL alone decides it (`/threads`), so
 * it can never disagree with the route, not even for one render.
 */
export function useGridOpen(): boolean {
  const { pathname } = useLocation();
  return parseRoute(pathname).liveColumns;
}
