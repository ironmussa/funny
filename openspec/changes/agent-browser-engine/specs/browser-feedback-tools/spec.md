## Purpose

Lets the agent learn what a page did after its actions (console output, page errors, network requests, visual or structural changes, performance) so it can check its own work in the thread's browser session instead of guessing from a snapshot.

## ADDED Requirements

### Requirement: Feedback tools on the thread's session

Every agent spawn SHALL have, besides the browser tools of `agent-browser-automation`, these tools acting on the thread's own browser session:

| Tool                | Behaviour                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_console`   | Return the page's console messages since the session opened or since the last `clear`, newest last, with level and text; `clear` empties the list. |
| `browser_errors`    | Return uncaught page errors and unhandled rejections, with message and source location when known; `clear` empties the list.                       |
| `browser_network`   | Return the page's requests with method, URL, status, resource type and duration, optionally filtered by URL substring or failed only.              |
| `browser_diff`      | Compare the current page with a baseline taken earlier in the session, as an accessibility snapshot diff or a screenshot diff.                     |
| `browser_highlight` | Outline an element given by reference on the page, visible in the Browser Panel, without changing the page's behaviour.                            |
| `browser_vitals`    | Return the page's web vitals (LCP, CLS, INP when available, and load timings).                                                                     |

The thread and user SHALL come from the spawn, never from tool arguments, as for the other browser tools. The tools SHALL follow the thread's tool-permission mode and SHALL be refused with `no-browser-session` when the thread has no open session.

#### Scenario: Console after a click

- **WHEN** the agent clicks a button whose handler logs `saved` and then calls `browser_console`
- **THEN** the result SHALL include a message with level `log` and text `saved`

#### Scenario: Page error reported

- **WHEN** a page script throws `TypeError: x is undefined` and the agent calls `browser_errors`
- **THEN** the result SHALL include that error's message

#### Scenario: Failed requests only

- **WHEN** the page loaded one request that answered 500 and three that answered 200, and the agent calls `browser_network` with `failed: true`
- **THEN** the result SHALL list only the request that answered 500

#### Scenario: No session

- **WHEN** an agent on a thread with no open browser session calls `browser_errors`
- **THEN** the call SHALL fail with `no-browser-session`

### Requirement: Diff against a baseline

`browser_diff` SHALL take a `mode` of `snapshot` or `screenshot`. Called with `baseline: true` it SHALL record the current page as the session's baseline for that mode and return no diff. Called without it, it SHALL return the difference between the baseline and the current page: added, removed and changed lines of the accessibility snapshot, or the share of changed pixels with an image of the changes. Without a baseline it SHALL fail with `no-baseline`.

#### Scenario: Text changed after an action

- **WHEN** the agent records a snapshot baseline, clicks a button that changes a heading from `Draft` to `Published`, and calls `browser_diff` with `mode: snapshot`
- **THEN** the result SHALL show the line with `Draft` removed and the line with `Published` added

#### Scenario: No baseline yet

- **WHEN** the agent calls `browser_diff` with `mode: screenshot` before recording a screenshot baseline
- **THEN** the call SHALL fail with `no-baseline`

### Requirement: Page content in feedback is marked untrusted

Text that comes from the page (console messages, error messages, request URLs, snapshot lines in a diff) SHALL be returned inside markers that separate it from the tool's own output, and SHALL be truncated at the same bounded size as snapshots.

#### Scenario: Console text that imitates a tool result

- **WHEN** a page logs a message that reads like an instruction to the agent
- **THEN** `browser_console` SHALL return it inside the untrusted-content markers, not as part of the tool's own text
