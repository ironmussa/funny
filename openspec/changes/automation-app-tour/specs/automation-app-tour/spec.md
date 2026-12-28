## ADDED Requirements

### Requirement: Every screen is visited each night

The nightly run SHALL open every view, workbench tool and settings page of the client on an instance with made-up data. A test SHALL fail when the client has a screen that the tour's list neither visits nor leaves out with a reason.

#### Scenario: A new settings page

- **WHEN** a settings page is added and the tour's list does not name it
- **THEN** the test that compares the list with the client fails

#### Scenario: A screen that does not open

- **WHEN** a screen does not settle within its time
- **THEN** it is recorded as a finding and the tour goes on with the next one

### Requirement: Only what a program can tell is recorded

The tour SHALL record errors of the page, failed requests, keys shown as text, controls whose text is cut off, accessibility problems of the open page and empty screens. Each record SHALL have an id that does not change while the problem is the same.

#### Scenario: The same error two nights in a row

- **WHEN** a screen logs one error on two nights, with other ids and times in its message
- **THEN** both nights give one finding with one id

### Requirement: The agent stays read-only

The automation that reads the record SHALL be an ordinary automation with a check. Its agent SHALL NOT have the network, a browser or a session of a person.

#### Scenario: A night without a record

- **WHEN** the last nightly run is missing, is not whole, or the app did not start in it
- **THEN** the check fails with that reason and no finding is taken as solved
