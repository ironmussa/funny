import { setThreadContextSource } from '@/lib/api/_core';
import { focusedThreadId } from '@/lib/thread-focus';

/**
 * Requests about a workspace run where the focused thread runs (see
 * `requestInThread`), so a sandbox thread's files, search and skills come
 * from its sandbox, never the local checkout.
 */
setThreadContextSource(focusedThreadId);
