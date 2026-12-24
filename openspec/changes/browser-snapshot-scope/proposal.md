# Browser snapshot scope, labels, network idle and click variants

## Why

The agent pays for the whole accessibility tree on every `browser_snapshot`, cannot tell unnamed icons apart, cannot open a context menu or hold a key while it clicks, and guesses with fixed delays when a page finishes loading its data.

## What Changes

- `browser_snapshot` takes `interactive`, `compact` and `selector`, and `annotate`, which returns the screenshot with each element's ref number drawn on it.
- `browser_act` gains `right_click` and `modifiers` (`alt`, `control`, `meta`, `shift`) for the three clicks.
- `browser_wait_for` gains `networkIdle`.

The defaults do not change: a snapshot without arguments is the whole page.

Network idle is read from the panel's CDP client, not from agent-browser's `wait --load networkidle`: version 0.45.1 counts only requests that start after the command, so it reports a page still waiting for its data as idle.

## Out of scope

- `snapshot --delta`: refs are scoped to one full snapshot.
- Several actions in one call (`batch`): each action checks control, dialogs and permissions.

## Impact

`packages/core/src/chrome/`, `packages/runtime/src/services/browser-automation/`, the tool cards in `packages/client`.
