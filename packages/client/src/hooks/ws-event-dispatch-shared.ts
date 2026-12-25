import { useThreadStore } from '@/stores/thread-store';

export type ThreadStoreState = ReturnType<typeof useThreadStore.getState>;

export function notifyReviewDirty(threadId: string): void {
  import('@/stores/review-pane-store').then(({ useReviewPaneStore }) => {
    useReviewPaneStore.getState().notifyDirty(threadId);
  });
}
