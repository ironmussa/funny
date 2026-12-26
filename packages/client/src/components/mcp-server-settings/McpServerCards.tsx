import type { McpServer, McpServerType } from '@funny/shared';
import {
  Trash2,
  Globe,
  Terminal,
  Download,
  ShieldAlert,
  KeyRound,
  Check,
  X,
  FileJson,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import type { McpConnectionSummary } from '@/lib/api/mcp-connections';
import { openClaudeSettingsInEditor } from '@/lib/claude-settings';

import { McpSignInBadge, McpSignOutButton } from './McpSignIns';

export interface RecommendedServer {
  name: string;
  description: string;
  type: McpServerType;
  url?: string;
  command?: string;
  args?: string[];
}

function isClaudeAiConnectorName(name: string): boolean {
  return name.startsWith('claude.ai') || name.startsWith('claude_ai_');
}

function ClaudeSettingsEditorButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className={className}
      data-testid="mcp-edit-claude-settings"
      onClick={() => void openClaudeSettingsInEditor()}
    >
      <FileJson className="icon-xs mr-1" />
      {t('mcp.editClaudeSettings')}
    </Button>
  );
}

function McpServerToggle({
  server,
  toggling,
  isDisabled,
  onToggle,
}: {
  server: McpServer;
  toggling: boolean;
  isDisabled: boolean;
  onToggle: (disabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const notToggleable = server.toggleable === false;
  const isClaudeAi = isClaudeAiConnectorName(server.name);
  const tooltipKey =
    server.provider === 'codex'
      ? 'mcp.externalToggleTooltipCodex'
      : isClaudeAi
        ? 'mcp.externalToggleTooltipClaudeAi'
        : 'mcp.externalToggleTooltipPlugin';

  const switchControl = (
    <Switch
      data-testid={`mcp-toggle-${server.name}`}
      checked={!isDisabled}
      onCheckedChange={(checked) => onToggle(!checked)}
      disabled={toggling || notToggleable}
    />
  );

  if (!notToggleable) return switchControl;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex cursor-not-allowed"
          data-testid={`mcp-toggle-disabled-wrap-${server.name}`}
        >
          {switchControl}
        </span>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-xs text-left">
        <p className="leading-snug">{t(tooltipKey)}</p>
      </TooltipContent>
    </Tooltip>
  );
}

const PROTOCOL_BADGE_VARIANT = {
  http: 'info',
  sse: 'warning',
  stdio: 'success',
} as const satisfies Record<McpServerType, 'info' | 'warning' | 'success'>;

function McpProtocolBadge({ type }: { type: McpServerType }) {
  return (
    <Badge
      variant={PROTOCOL_BADGE_VARIANT[type]}
      size="xs"
      corners="square"
      caps
      data-testid={`mcp-protocol-badge-${type}`}
    >
      {type === 'stdio' ? <Terminal className="icon-2xs" /> : <Globe className="icon-2xs" />}
      {type}
    </Badge>
  );
}

function McpStatusBadge({
  children,
  tone,
  testId,
}: {
  children: ReactNode;
  tone: 'error' | 'muted';
  testId?: string;
}) {
  if (tone === 'error') {
    return (
      <Badge variant="error" size="xs" corners="square" data-testid={testId}>
        {children}
      </Badge>
    );
  }
  return (
    <Badge variant="subtle" size="xs" corners="square" data-testid={testId}>
      {children}
    </Badge>
  );
}

/**
 * Whether the card offers a sign-in: the sign-in ended, or there is none and
 * the server asks for one. An expired token in the configuration reads as a
 * failed connection, so an HTTP server that failed can be signed in to as well.
 */
function offersSignIn(server: McpServer, connection: McpConnectionSummary | undefined): boolean {
  if (server.disabled || connection?.state === 'active') return false;
  if (connection || server.status === 'needs_auth') return true;
  return server.status === 'error' && server.type === 'http' && server.toggleable !== false;
}

export function InstalledServerCard({
  server,
  projectId,
  connection,
  onError,
  onRemove,
  removing,
  onToggle,
  toggling,
  onAuthenticate,
  authenticating,
  onSetToken,
  settingToken,
}: {
  server: McpServer;
  projectId: string;
  /** The member's sign-in to it through funny, if any. */
  connection?: McpConnectionSummary;
  onError: (message: string | null) => void;
  onRemove: () => void;
  removing: boolean;
  onToggle: (disabled: boolean) => void;
  toggling: boolean;
  onAuthenticate?: () => void;
  authenticating?: boolean;
  onSetToken?: (token: string) => void;
  settingToken?: boolean;
}) {
  const { t } = useTranslation();
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [tokenValue, setTokenValue] = useState('');
  const isDisabled = server.disabled === true;
  const showClaudeSettingsEditor =
    server.toggleable === false && isClaudeAiConnectorName(server.name);
  const needsAuthActions = offersSignIn(server, connection);
  // Agents reach a signed-in server through funny, so what the agent's own CLI
  // found without the token says nothing about it.
  const failed = server.status === 'error' && connection?.state !== 'active';

  return (
    <Card
      data-testid={`mcp-installed-card-${server.name}`}
      flat
      tone={isDisabled ? 'disabled' : failed ? 'error' : needsAuthActions ? 'warning' : 'default'}
      className="flex flex-col"
    >
      <CardHeader size="sm" layout="row">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle size="sm" truncate muted={isDisabled}>
              {server.name}
            </CardTitle>
            <McpProtocolBadge type={server.type} />
            {!isDisabled && failed && (
              <McpStatusBadge testId={`mcp-status-error-${server.name}`} tone="error">
                <X className="icon-2xs" />
                {t('mcp.failed')}
              </McpStatusBadge>
            )}
            {connection && <McpSignInBadge connection={connection} />}
            {isDisabled && (
              <McpStatusBadge testId={`mcp-status-disabled-${server.name}`} tone="muted">
                {t('mcp.disabled')}
              </McpStatusBadge>
            )}
            {server.toggleable === false && (
              <McpStatusBadge testId={`mcp-status-managed-${server.name}`} tone="muted">
                {t('mcp.managedExternally')}
              </McpStatusBadge>
            )}
          </div>
          <CardDescription size="sm" truncate className="mt-1">
            {server.url || [server.command, ...(server.args || [])].join(' ')}
          </CardDescription>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {showClaudeSettingsEditor && !needsAuthActions && <ClaudeSettingsEditorButton />}
          {connection && (
            <McpSignOutButton projectId={projectId} connection={connection} onError={onError} />
          )}
          <McpServerToggle
            server={server}
            toggling={toggling}
            isDisabled={isDisabled}
            onToggle={onToggle}
          />
          <TooltipIconButton
            variant="muted-destructive"
            onClick={onRemove}
            disabled={removing}

            tooltip={t('common.delete')}
          >
            {removing ? <Spinner size="sm" /> : <Trash2 className="icon-sm" />}
          </TooltipIconButton>
        </div>
      </CardHeader>
      {needsAuthActions && (
        <CardFooter size="sm" layout="stack">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline-warning"
              size="xs"
              onClick={onAuthenticate}
              disabled={authenticating || settingToken}
              data-testid={`mcp-oauth-${server.name}`}
            >
              {authenticating ? (
                <Spinner size="xs" className="mr-1" />
              ) : (
                <ShieldAlert className="icon-xs mr-1" />
              )}
              {authenticating
                ? t('mcp.authenticating')
                : t(connection ? 'mcp.signInAgain' : 'mcp.signIn')}
            </Button>
            <Button
              variant={showTokenInput ? 'secondary' : 'outline'}
              size="xs"
              onClick={() => setShowTokenInput(!showTokenInput)}
              disabled={authenticating || settingToken}
              data-testid={`mcp-manual-token-${server.name}`}
            >
              <KeyRound className="icon-xs mr-1" />
              {t('mcp.manualToken')}
            </Button>
            {showClaudeSettingsEditor && <ClaudeSettingsEditorButton />}
          </div>
          {showTokenInput && (
            <div className="flex items-center gap-2">
              <Input
                type="password"
                value={tokenValue}
                onChange={(e) => setTokenValue(e.target.value)}
                placeholder={t('mcp.tokenPlaceholder')}
                className="flex-1"
                data-testid={`mcp-token-input-${server.name}`}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (tokenValue && onSetToken) {
                    onSetToken(tokenValue);
                    setTokenValue('');
                    setShowTokenInput(false);
                  }
                }}
                disabled={!tokenValue || settingToken}
                data-testid={`mcp-token-save-${server.name}`}
              >
                {settingToken ? <Spinner size="xs" /> : <Check className="icon-xs" />}
              </Button>
            </div>
          )}
        </CardFooter>
      )}
    </Card>
  );
}

export function RecommendedServerCard({
  server,
  installed,
  onInstall,
  installing,
}: {
  server: RecommendedServer;
  installed: boolean;
  onInstall: () => void;
  installing: boolean;
}) {
  const { t } = useTranslation();

  return (
    <Card data-testid={`mcp-recommended-card-${server.name}`} flat className="flex h-full flex-col">
      <CardHeader size="sm" spacing="loose" className="flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle size="sm">{server.name}</CardTitle>
          <McpProtocolBadge type={server.type} />
        </div>
        <CardDescription size="sm" clamp>
          {server.description}
        </CardDescription>
      </CardHeader>
      <CardFooter size="sm">
        <Button
          variant={installed ? 'ghost' : 'outline'}
          size="sm"
          onClick={onInstall}
          disabled={installed || installing}
          className="w-full"
          data-testid={`mcp-install-${server.name}`}
        >
          {installing ? (
            <Spinner size="xs" className="mr-1" />
          ) : installed ? null : (
            <Download className="icon-xs mr-1" />
          )}
          {installed ? t('mcp.installed') : installing ? t('mcp.installing') : t('mcp.install')}
        </Button>
      </CardFooter>
    </Card>
  );
}
