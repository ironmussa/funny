import {
  TOOL_GROUPS,
  type ToolDef,
  type ToolGroup,
  type ToolPanelContext,
  availableTools,
} from '@/lib/tool-panels/registry';
import { type ViewDef, viewAcceptsTool } from '@/lib/views/registry';

export interface LauncherGroup {
  group: ToolGroup;
  tools: ToolDef[];
}

/**
 * The launcher's list (openspec `unified-tool-workbench`): the tools available
 * for the open thread or project AND accepted by the active view, by group in
 * display order, empty groups left out. The test runner is a view, not a tab,
 * but the launcher lists it too where the view accepts it.
 */
export function launcherGroups(ctx: ToolPanelContext, view: ViewDef): LauncherGroup[] {
  const tools = availableTools(ctx).filter((tool) => viewAcceptsTool(view, tool.id));
  return TOOL_GROUPS.flatMap((group) => {
    const inGroup = tools.filter((tool) => tool.group === group);
    return inGroup.length > 0 ? [{ group, tools: inGroup }] : [];
  });
}
