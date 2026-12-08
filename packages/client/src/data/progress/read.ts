import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { finishedProgressKey, touchFinishedProgress } from './queries';

/** The content of a progress file whose run was seen finished this session. */
export function readFinishedProgress(
  path: string,
  layer: DataLayer = getDataLayer(),
): string | undefined {
  const content = layer.queryClient.getQueryData<string>(finishedProgressKey(path));
  if (content !== undefined) touchFinishedProgress(path, layer.queryClient);
  return content;
}
