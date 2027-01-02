import { useDataQuery } from '../hooks';
import { modelRouterQuery } from './queries';

/** Whether the picker may offer the automatic model; false until the server says so. */
export function useAutoModelAvailable(): boolean {
  return useDataQuery(modelRouterQuery).data?.available === true;
}
