import { useEffect, useState } from 'react';

/**
 * `value`, but turning on only once it has stayed on for `delayMs`, so a
 * short wait shows no spinner at all instead of a blink. Turns off at once.
 */
export function useDelayedFlag(value: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!value) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [value, delayMs]);
  return value && shown;
}
