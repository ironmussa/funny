/**
 * ConnectRunnerCard — the canonical "start a runner and link it" UI, the same in
 * the onboarding banner's dialog and in Settings ▸ Runners.
 *
 * With device-link enrollment the runner needs no token or shared secret up
 * front: the operator runs one zero-config command, the runner prints a short
 * code, and the user approves that code here. It deliberately does NOT show a
 * `--token`-only command, which the CLI would reject for a missing `--secret`.
 */

import { Check, Copy, ExternalLink } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { LinkRunnerForm } from '@/components/LinkRunnerForm';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

/**
 * Published Railway template code for the funny runner (the "funny-runner"
 * template, whose service config lives in railway.runner.json). Empty until the
 * maintainer publishes it in Railway's template composer and pastes the code
 * here. When set, a "Deploy on Railway" button appears that prefills
 * TEAM_SERVER_URL with this server's origin — a true one-click runner with no
 * env vars to fill in (device-link handles auth). Gated so we never render a
 * dead link.
 */
const RAILWAY_RUNNER_TEMPLATE_CODE = '';

interface Props {
  /** A runner was approved here: read the list of runners again. */
  onLinked: () => void;
  className?: string;
}

function Step({ number, children }: { number: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span className="text-primary mt-0.5 font-mono">{number}.</span>
      <div className="min-w-0 flex-1 space-y-2">{children}</div>
    </li>
  );
}

export function ConnectRunnerCard({ onLinked, className }: Props) {
  const [copied, setCopied] = useState(false);

  const serverUrl = window.location.origin;
  const installCommand = `bunx @ironmussa/funny --team ${serverUrl}`;
  const railwayDeployUrl = RAILWAY_RUNNER_TEMPLATE_CODE
    ? `https://railway.com/new/template/${RAILWAY_RUNNER_TEMPLATE_CODE}?TEAM_SERVER_URL=${encodeURIComponent(serverUrl)}`
    : null;

  const handleCopy = () => {
    navigator.clipboard.writeText(installCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast.success('Command copied');
  };

  return (
    <ol
      className={cn('text-muted-foreground space-y-3 text-xs', className)}
      data-testid="connect-runner-card"
    >
      <Step number={1}>
        <p>
          Install Bun on the machine that will run your agents:{' '}
          <code className="bg-muted rounded px-1 py-0.5">
            curl -fsSL https://bun.sh/install | bash
          </code>
        </p>
      </Step>

      <Step number={2}>
        <p>Run this command on that machine. It prints a short code.</p>
        <div className="flex items-center gap-2">
          <code
            className="bg-muted text-foreground flex-1 truncate rounded px-3 py-2 font-mono text-xs"
            data-testid="connect-runner-command"
          >
            {installCommand}
          </code>
          <Button
            size="icon-sm"
            variant="outline"
            onClick={handleCopy}
            className="shrink-0"
            aria-label="Copy command"
            data-testid="connect-runner-copy"
          >
            {copied ? <Check className="icon-sm" /> : <Copy className="icon-sm" />}
          </Button>
        </div>
        {railwayDeployUrl && (
          <div className="flex items-center gap-2">
            <span>Or deploy a cloud runner:</span>
            <Button
              size="sm"
              variant="outline"
              data-testid="connect-runner-railway"
              render={<a href={railwayDeployUrl} target="_blank" rel="noopener noreferrer" />}
            >
              <ExternalLink className="icon-sm mr-1" />
              Deploy on Railway
            </Button>
          </div>
        )}
      </Step>

      <Step number={3}>
        <p>Enter the code here and approve the runner. It is online within a few seconds.</p>
        <LinkRunnerForm onLinked={onLinked} />
      </Step>
    </ol>
  );
}
