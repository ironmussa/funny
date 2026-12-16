import { useState } from 'react';

/**
 * Whether `flag` has been true at least once in this component's life. A view
 * kept under `<Activity>` uses it to mount on its first visit only, and to stay
 * mounted (hidden) after it is left.
 */
export function useHasBeenTrue(flag: boolean): boolean {
  const [was, setWas] = useState(flag);
  if (flag && !was) {
    // React's "adjust state during render": no extra commit with the old value.
    setWas(true);
    return true;
  }
  return was;
}
