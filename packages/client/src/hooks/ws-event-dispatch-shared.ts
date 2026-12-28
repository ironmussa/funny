import { useThreadStore } from '@/stores/thread-store';

export type ThreadStoreState = ReturnType<typeof useThreadStore.getState>;

/** `checkouts`: the folders that changed, when the runner named them. */
export function notifyReviewDirty(threadId: string, checkouts?: readonly string[]): void {
  import('@/stores/review-pane-store').then(({ useReviewPaneStore }) => {
    useReviewPaneStore.getState().notifyDirty(threadId, checkouts);
  });
}
