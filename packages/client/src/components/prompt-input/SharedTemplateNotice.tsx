import type { AgentTemplate, McpServer } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useAuthStore } from '@/stores/auth-store';

/** What a server of the template runs or connects to. */
function serverLine(server: McpServer): string {
  const target = server.url ?? [server.command, ...(server.args ?? [])].filter(Boolean).join(' ');
  return target ? `${server.name}: ${target}` : server.name;
}

/** The parts of a template that decide what the agent is told and what it runs. */
function templateParts(template: AgentTemplate): Array<{ key: string; lines: string[] }> {
  return [
    { key: 'systemPrompt', lines: template.systemPrompt ? [template.systemPrompt] : [] },
    { key: 'mcpServers', lines: (template.mcpServers ?? []).map(serverLine) },
    { key: 'skillPaths', lines: template.customSkillPaths ?? [] },
  ].filter((part) => part.lines.length > 0);
}

/**
 * Under the editor of a new thread: the chosen template is another user's, so
 * its instructions and servers are shown before the agent runs with them.
 */
export function SharedTemplateNotice({
  show,
  template,
}: {
  show: boolean;
  template: AgentTemplate | undefined;
}) {
  const { t } = useTranslation();
  const userId = useAuthStore((s) => s.user?.id);
  if (!show || !template || !template.shared || template.userId === userId) return null;

  return (
    <div className="border-t px-3 py-2" data-testid="prompt-shared-template-notice">
      <Collapsible>
        <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
          <span>{t('prompt.sharedTemplate.notice')}</span>
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="xs" data-testid="prompt-shared-template-show">
              {t('prompt.sharedTemplate.show')}
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <ScrollArea className="mt-2 max-h-60">
            <dl className="space-y-2 text-xs">
              {templateParts(template).map((part) => (
                <div key={part.key}>
                  <dt className="font-medium">{t(`prompt.sharedTemplate.${part.key}`)}</dt>
                  <dd className="text-muted-foreground font-mono wrap-break-word whitespace-pre-wrap">
                    {part.lines.join('\n')}
                  </dd>
                </div>
              ))}
            </dl>
          </ScrollArea>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
