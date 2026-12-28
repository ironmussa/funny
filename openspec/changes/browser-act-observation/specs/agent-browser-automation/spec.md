## ADDED Requirements

### Requirement: An action answers with what it changed

Unless the agent passes `observe: false`, `browser_act` SHALL answer with what the action changed on the page: the lines of the latest snapshot that were removed and added, with the references of the new elements, or the whole page when it navigated or most of it changed. The change SHALL cover the part of the page the latest snapshot covered; when that part no longer exists, the whole page. The answer SHALL also name requests of the action that failed or were still open, and errors the page threw. Text from the page SHALL be marked as untrusted and truncated at the snapshot's size. When the page cannot be read after the action, the call SHALL still succeed and SHALL tell the agent to take a snapshot.

#### Scenario: A click adds elements

- **WHEN** the agent clicks a button that adds another button to the page
- **THEN** the answer SHALL show the added lines with the new button's reference, without the unchanged rest of the page, and the agent SHALL be able to act on that reference

#### Scenario: A request fails

- **WHEN** the action sends a request that answers 500
- **THEN** the answer SHALL name the request and its status

#### Scenario: Nothing changed

- **WHEN** the action changes nothing in the part of the page the latest snapshot covered
- **THEN** the answer SHALL say so, and SHALL name that part when it is not the whole page

#### Scenario: The user takes the page during the action

- **WHEN** the user takes control before the action ends
- **THEN** the answer SHALL contain nothing about the page's content

#### Scenario: Turned off

- **WHEN** the agent passes `observe: false`
- **THEN** the answer SHALL contain only the page's URL and title and what was done, and the next observed action SHALL include the changes

## MODIFIED Requirements

### Requirement: References expire

Element references SHALL belong to one snapshot generation. A reference SHALL become invalid when the main frame navigates, when a newer snapshot is taken, when an action's answer shows that its element is gone, or when control changes between user and agent. References of the unchanged part of the page SHALL stay valid after an action, and those an action's answer gives SHALL be valid. Using an invalid reference SHALL fail with error `stale-ref` and SHALL NOT act on any element.

#### Scenario: Navigation invalidates references

- **WHEN** the agent takes a snapshot, the page navigates, and the agent then calls `browser_act { action: "click", ref: "e5" }` with a reference of that snapshot
- **THEN** the call SHALL fail with `stale-ref` telling the agent to take a new snapshot

#### Scenario: Newer snapshot invalidates older references

- **WHEN** the agent takes snapshot 1, then snapshot 2, then acts with a reference that appeared only in snapshot 1
- **THEN** the call SHALL fail with `stale-ref`

#### Scenario: Removed element

- **WHEN** an action removes an element, its answer shows it, and the agent acts on that element's reference
- **THEN** the call SHALL fail with `stale-ref`
