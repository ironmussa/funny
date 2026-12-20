import { toast } from '@/components/ui/toast';
import { codeToursApi } from '@/lib/api/code-tours';
import { useUIStore } from '@/stores/ui-store';

interface RequestCodeTourOptions {
  threadId: string;
  prNumber?: number;
  prTitle?: string;
  baseBranch?: string;
  headBranch?: string;
}

/**
 * Launch a dedicated background thread (like an automation run) to inspect the
 * diff / PR and publish the Code Tour directly back to `threadId`.
 */
export async function requestCodeTourFromAgent(
  opts: RequestCodeTourOptions,
): Promise<string | null> {
  const result = await codeToursApi.generate({
    threadId: opts.threadId,
    prNumber: opts.prNumber,
    prTitle: opts.prTitle,
    baseBranch: opts.baseBranch,
    headBranch: opts.headBranch,
  });

  if (result.isErr()) {
    toast.error('Could not launch Code Tour thread', {
      description: result.error.message,
    });
    return null;
  }

  useUIStore.getState().setSelectedCodeTourThreadId(opts.threadId);
  toast.success('Code Tour thread started', {
    description: 'A dedicated thread is building your Code Tour in parallel.',
  });
  return result.value.generatorThreadId;
}
