## ADDED Requirements

### Requirement: Narrowed and labelled snapshots

`browser_snapshot` SHALL accept `interactive` (only elements with a reference), `compact` (no empty structural elements) and `selector` (only the elements under a CSS selector). With `annotate` it SHALL return a viewport screenshot on which label `N` marks the element with reference `eN`, and every labelled reference SHALL be valid until the snapshot's references expire. Without these arguments the snapshot SHALL cover the whole page.

#### Scenario: Only the controls

- **WHEN** the agent calls `browser_snapshot { interactive: true }`
- **THEN** the result SHALL list the page's controls with their references and SHALL leave out its paragraphs

#### Scenario: Labelled element outside the selected part

- **WHEN** the agent calls `browser_snapshot { selector: "main", annotate: true }` and acts on a labelled reference outside `main`
- **THEN** the action SHALL be performed

#### Scenario: Selector without a match

- **WHEN** the selector matches nothing
- **THEN** the call SHALL fail with a message naming the selector

### Requirement: Right click and modifier keys

`browser_act` SHALL support `right_click`, and `click`, `double_click` and `right_click` SHALL accept the modifier keys to hold, by reference and by coordinates. The keys SHALL be released after the action, also when it fails.

#### Scenario: Modifier by coordinates

- **WHEN** the agent clicks at coordinates with `modifiers: ["control"]` and then clicks again without modifiers
- **THEN** the page SHALL see Control held on the first click only

### Requirement: Wait for network idle

`browser_wait_for { networkIdle: true }` SHALL wait until the page has loaded and has had no request in flight for a short period, counting requests that started before the call but after the runner's client attached to the tab. An open `EventSource` SHALL NOT count as a request in flight. It SHALL fail with `action-timeout` when that does not happen in time.

#### Scenario: Request already in flight

- **WHEN** the page is waiting for its data and the agent calls `browser_wait_for { networkIdle: true }`
- **THEN** the call SHALL return after that request ended

#### Scenario: Page that polls

- **WHEN** the page sends requests with no quiet period between them
- **THEN** the call SHALL fail with `action-timeout` after its timeout
