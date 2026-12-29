import type { EnrollmentInfo } from '@funny/shared/runner-protocol';
import { useState } from 'react';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';

/**
 * LinkRunnerForm — device-link enrollment approval. The operator starts a
 * zero-config runner, which prints a short code; the user enters it here,
 * confirms the runner's identity, and approves — after which the runner
 * receives its credentials automatically (no token/secret to copy).
 */
export function LinkRunnerForm({ onLinked }: { onLinked: () => void }) {
  const [code, setCode] = useState('');
  const [looking, setLooking] = useState(false);
  const [approving, setApproving] = useState(false);
  const [pending, setPending] = useState<EnrollmentInfo | null>(null);

  const handleLookup = async () => {
    const trimmed = code.trim();
    if (!trimmed) return;
    setLooking(true);
    const result = await api.getRunnerEnrollment(trimmed);
    setLooking(false);
    if (result.isOk()) {
      setPending(result.value);
    } else {
      toast.error('Unknown or expired code');
    }
  };

  const handleApprove = async () => {
    if (!pending) return;
    setApproving(true);
    const result = await api.approveRunnerEnrollment(pending.userCode);
    setApproving(false);
    if (result.isOk()) {
      toast.success('Runner linked');
      setPending(null);
      setCode('');
      onLinked();
    } else {
      toast.error('Failed to link runner');
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        mono
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') handleLookup();
        }}
        placeholder="Enter runner code, e.g. WXYZ-1234"
        caps
        className="flex-1"
        data-testid="link-runner-code"
      />
      <Button
        size="sm"
        variant="outline"
        onClick={handleLookup}
        disabled={!code.trim() || looking}
        className="shrink-0"
        data-testid="link-runner-submit"
      >
        {looking ? 'Checking…' : 'Link a runner'}
      </Button>

      <ConfirmDialog
        open={!!pending}
        onOpenChange={(open) => !open && setPending(null)}
        title="Approve this runner?"
        description={
          pending
            ? `Link "${pending.hostname}" (${pending.os}, from ${pending.ip || 'unknown IP'}) ` +
              `to your account? Only approve runners you started.`
            : ''
        }
        confirmLabel="Approve"
        loading={approving}
        onCancel={() => setPending(null)}
        onConfirm={handleApprove}
      />
    </div>
  );
}
