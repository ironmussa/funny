# Browser actions answer with what they changed

## Why

`browser_act` said only "Clicked ref e5". To see the result the agent took another `browser_snapshot`, the whole page again, and also `browser_network` or `browser_errors` when something failed. On a page of 250 links that is 19,700 characters after each action, for a change of four lines.

agent-browser 0.45.1, the version funny pins, reports the change with the action itself (`--observe`).

## What Changes

- `browser_act` answers with what the action changed on the page (lines removed and added, with the new refs), the requests that failed or are still loading, and the errors the page threw. `observe: false` turns it off.
- `browser_snapshot` is the base of those changes. A change covers the same part of the page as the latest snapshot (`interactive`, `compact`, `selector`).
- Refs follow the change: the ones on lines that went expire, the new ones are valid, the rest stay valid. The whole page is told when most of it changed, when it navigated, or when the change is against a snapshot the agent does not have.
- Nothing about the page is told when the user took it, or a dialog opened, meanwhile.
- The tool instructions no longer ask for a snapshot after each action.

This replaces the "Out of scope" note on `snapshot --delta` of `browser-snapshot-scope`.

## Decisions

- **On by default.** An agent that acts almost always looks at the result next. `device_act` already answers this way.
- **funny keeps the latest tree** and applies the change to it (`RefGenerations.applyChange`), instead of trusting agent-browser's own refs: it keeps old refs resolvable, so a stale one could hit another element.
- **A report never fails the action.** The action was done; an error would make the agent repeat it. An unknown shape reads as no report, and funny reads the page itself.
- **Mouse presses at coordinates** (and a drag to coordinates) are several commands without a report of their own, so the page is read after them, without the requests.

## Out of scope

- Changes that come later, from a timer: `browser_wait_for`.
- Observing `browser_navigate` and `browser_evaluate`.
- Several actions in one call.

## Impact

`packages/runtime/src/services/browser-automation/`, `browser-engine/agent-browser-schemas.ts`, `openwiki/integrations/agent-browser.md`. No client or protocol change.
