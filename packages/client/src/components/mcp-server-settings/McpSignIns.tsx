import type { AgentProvider, McpServer } from '@funny/shared';
import { Check, LogOut, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingsSection } from '@/components/settings/SettingRow';
import { Badge } from '@/components/ui/badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { signOutOfMcpServer } from '@/data/mcp-connections/actions';
import type { McpConnectionSummary } from '@/lib/api/mcp-connections';

function sameAddress(a: string, b: string | undefined): boolean {
  if (b === undefined || !URL.canParse(a) || !URL.canParse(b)) return false;
  return new URL(a).href === new URL(b).href;
}

/** The member's sign-in to `server`: one to another address is not for it. */
export function signInTo(
  server: McpServer,
  connections: McpConnectionSummary[],
): McpConnectionSummary | undefined {
  return connections.find(
    (c) => c.serverName === server.name && sameAddress(c.serverUrl, server.url),
  );
}

/** Whether the member is signed in, until when, or has to sign in again. */
export function McpSignInBadge({ connection }: { connection: McpConnectionSummary }) {
  const { t, i18n } = useTranslation();
  const testId = `mcp-sign-in-${connection.serverName}`;
  if (connection.state === 'ended') {
    return (
      <Badge variant="warning" size="xs" corners="square" data-testid={testId}>
        <ShieldAlert className="icon-2xs" />
        {t('mcp.signInAgain')}
      </Badge>
    );
  }
  const date = connection.endsAt && new Date(connection.endsAt).toLocaleString(i18n.language);
  return (
    <WithTooltip label={t('mcp.signedInHint')}>
      <Badge variant="success" size="xs" corners="square" data-testid={testId}>
        <Check className="icon-2xs" />
        {date ? t('mcp.signedInUntil', { date }) : t('mcp.signedIn')}
      </Badge>
    </WithTooltip>
  );
}

export function McpSignOutButton({
  projectId,
  connection,
  onError,
}: {
  projectId: string;
  connection: McpConnectionSummary;
  onError: (message: string | null) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    onError(null);
    const result = await signOutOfMcpServer(projectId, connection.id);
    if (result.isErr()) onError(result.error.message);
    setBusy(false);
  };
  return (
    <TooltipIconButton
      variant="ghost"
      onClick={signOut}
      disabled={busy}
      tooltip={t('mcp.signOut')}
      data-testid={`mcp-sign-out-${connection.serverName}`}
    >
      {busy ? <Spinner size="sm" /> : <LogOut className="icon-sm" />}
    </TooltipIconButton>
  );
}

/** Sign-ins that no server of the chosen agent's list stands for. */
export function OtherSignIns({
  projectId,
  connections,
  agent,
  onError,
}: {
  projectId: string;
  connections: McpConnectionSummary[];
  agent: AgentProvider;
  onError: (message: string | null) => void;
}) {
  const { t } = useTranslation();
  if (connections.length === 0) return null;
  return (
    <div data-testid="mcp-other-sign-ins">
      <SettingsSection settingId="mcp-server.other-sign-ins" className="mb-1 px-0 pb-0">
        {t('mcp.otherSignIns')}
      </SettingsSection>
      <p className="text-muted-foreground mb-2 text-xs">
        {t('mcp.otherSignInsDescription', { agent: agent === 'codex' ? 'Codex' : 'Claude Code' })}
      </p>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {connections.map((connection) => (
          <Card key={connection.id} flat>
            <CardHeader size="sm" layout="row">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle size="sm" truncate>
                    {connection.serverName}
                  </CardTitle>
                  <McpSignInBadge connection={connection} />
                </div>
                <CardDescription size="sm" truncate className="mt-1">
                  {connection.serverUrl}
                </CardDescription>
              </div>
              <McpSignOutButton projectId={projectId} connection={connection} onError={onError} />
            </CardHeader>
          </Card>
        ))}
      </div>
    </div>
  );
}
