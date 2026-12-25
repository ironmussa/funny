import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useThreadById } from '@/lib/thread-selectors';
import { canOpenOnHost } from '@/lib/thread-variant';

/**
 * `canOpenOnHost` for the focused thread (the same thread
 * `lib/thread-context-source.ts` routes requests to). True outside a thread.
 */
export function useOpenThreadOnHost(): boolean {
  return canOpenOnHost(useThreadById(useFocusedThreadId()));
}
