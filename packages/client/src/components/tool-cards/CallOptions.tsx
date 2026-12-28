import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';

import { formatDurationMs } from './mcp-tool';

/** The options an agent set for a call, as small tags; nothing when it set none. */
export function CallOptions({
  type = null,
  model = null,
  timeoutMs = null,
  background = false,
  unsandboxed = false,
}: {
  /** The kind of subagent. */
  type?: string | null;
  model?: string | null;
  timeoutMs?: number | null;
  background?: boolean;
  unsandboxed?: boolean;
}) {
  const { t } = useTranslation();
  const tags = [
    type,
    model,
    timeoutMs !== null &&
      t('tools.commandTimeout', { duration: formatDurationMs(timeoutMs).replace(/ 0s$/, '') }),
    background && t('tools.commandBackground'),
  ].filter((tag) => tag !== null && tag !== false);
  if (tags.length === 0 && !unsandboxed) return null;
  return (
    <div className="flex flex-wrap gap-1" data-testid="call-options">
      {tags.map((tag) => (
        <Badge key={tag} variant="subtle" size="xs" weight="normal">
          {tag}
        </Badge>
      ))}
      {unsandboxed && (
        <Badge variant="warning" size="xs" weight="normal">
          {t('tools.commandUnsandboxed')}
        </Badge>
      )}
    </div>
  );
}
