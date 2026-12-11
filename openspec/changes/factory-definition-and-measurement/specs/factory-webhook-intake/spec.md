# Spec Delta

## Purpose

Lets GitHub tell the factory that something changed in a repository, so it reacts in seconds instead of at the next poll, and lets a repository declare which labels start which flow.

## ADDED Requirements

### Requirement: Signed GitHub webhooks are accepted and others refused

The system SHALL accept a GitHub webhook delivery only when its signature matches the deployment's GitHub App webhook secret. It SHALL answer any other request as unauthorized and SHALL NOT act on it.

#### Scenario: A valid delivery

- **WHEN** GitHub delivers an `issues` event with a valid signature
- **THEN** the system answers success

#### Scenario: A bad signature

- **WHEN** a request arrives with a missing or wrong signature
- **THEN** the system answers 401 and no factory is woken

#### Scenario: No webhook secret configured

- **WHEN** the deployment's App has no webhook secret
- **THEN** every delivery is refused, the App settings say webhooks are off, and factories keep working by polling

### Requirement: A repeated delivery is ignored

The system SHALL act on each delivery id once.

#### Scenario: GitHub redelivers

- **WHEN** a delivery arrives with an id already seen
- **THEN** the system answers success and wakes nothing

### Requirement: A delivery only wakes the watcher

On an accepted delivery about issues, pull requests, check suites or issue comments, the system SHALL make the factories of the named repository check GitHub at once. The system SHALL take every fact it acts on from its own reads of GitHub, never from the delivery's body.

#### Scenario: An issue is labelled

- **WHEN** an accepted delivery says an issue of a repository was labelled with a factory's label
- **THEN** that factory reads the repository's labelled issues within seconds and admits the issue if its own read shows the label

#### Scenario: The body lies

- **WHEN** an accepted delivery names an issue that does not carry the label on GitHub
- **THEN** the factory's read finds nothing to admit and no run starts

#### Scenario: A burst of deliveries

- **WHEN** twenty deliveries for one repository arrive within a second
- **THEN** the repository's factories check GitHub once for the burst

### Requirement: Polling remains

The system SHALL keep polling every factory's repository. It SHALL poll less often a repository that delivered a webhook recently.

#### Scenario: Webhooks stop arriving

- **WHEN** a repository delivers no webhook for more than ten minutes
- **THEN** its factories return to the normal polling interval

### Requirement: A repository may declare several intake labels

The definition file MAY declare a list of intake entries, each a label and a flow. With such a list, an automatic factory SHALL admit an open issue that carries an entry's label into that entry's flow. Without it, the factory's single label and flow SHALL apply. Two entries with the same label SHALL make the file invalid.

#### Scenario: Two labels, two flows

- **WHEN** the file maps `ready-for-agent` to `issue-to-merge` and `docs` to `issue-to-pr`, and an issue carries `docs`
- **THEN** the issue's run uses `issue-to-pr`

#### Scenario: An issue carries both labels

- **WHEN** an issue carries the labels of two entries
- **THEN** its run uses the flow of the entry that comes first in the file

#### Scenario: An entry names a flow that is not ready

- **WHEN** an entry's flow fails to load or is not proof-ready
- **THEN** the factory is blocked with a reason naming the entry
