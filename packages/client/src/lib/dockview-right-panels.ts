/**
 * Whether a dockview panel is a tool tab of the right workbench (openspec
 * `unified-tool-workbench`): any `tool:` panel but a terminal, which opens in
 * the bottom area. The right width is saved from these panels' group.
 */
export const isRightPanelId = (id: string) =>
  id.startsWith('tool:') && !id.startsWith('tool:terminal');
