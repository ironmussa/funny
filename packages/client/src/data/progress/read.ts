import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { finishedProgressKey } from './queries';

/** The content of a progress file whose run was seen finished this session. */
export function readFinishedProgress(
  path: string,
  layer: DataLayer = getDataLayer(),
): string | undefined {
  return layer.queryClient.getQueryData<string>(finishedProgressKey(path));
}
