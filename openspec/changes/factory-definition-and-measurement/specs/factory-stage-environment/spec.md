# Spec Delta

## Purpose

Limits what each step of a factory run can reach: which project secrets its agent receives and which network hosts it may contact, declared per step in the factory's definition file.

## ADDED Requirements

### Requirement: A step receives only the secrets declared for it

When the definition file lists `secrets` for a step, the system SHALL deliver to that step's agent only the project secrets whose names are listed. A step with no `secrets` key SHALL receive the secrets it receives today. An empty list SHALL deliver none. The limit SHALL apply after the personal override and the sandbox rule of project secrets.

#### Scenario: A step with an allow-list

- **WHEN** the project has secrets `NPM_TOKEN` and `STRIPE_KEY` and the implementing step declares `secrets: [NPM_TOKEN]`
- **THEN** the implementing agent's environment holds `NPM_TOKEN` and not `STRIPE_KEY`

#### Scenario: A step with an empty list

- **WHEN** a step declares `secrets: []`
- **THEN** its agent starts with no project secret

#### Scenario: A later step on the same thread

- **WHEN** a fix step follows up on the implementing thread and declares a different list
- **THEN** the agent start of the fix step receives the fix step's list

#### Scenario: A listed name has no secret

- **WHEN** a step lists a name no project secret has
- **THEN** the step starts without it, and the settings screen warns about the name

### Requirement: A step reaches only the hosts declared for it

When the definition file lists `network.allow` for a step, the system SHALL start that step's agent so that its commands can contact only the listed hosts. A step with no `network` key SHALL keep today's network access.

#### Scenario: A host outside the list

- **WHEN** a step declares `network.allow: [github.com]` and its agent runs a command that contacts another host
- **THEN** the connection is refused and the refusal names the host

#### Scenario: A host inside the list

- **WHEN** the same agent pushes to `github.com`
- **THEN** the push succeeds

### Requirement: A network policy that cannot be enforced refuses the step

The system SHALL refuse to start a step that declares a network policy when the step's provider, or the runner it would run on, cannot enforce that policy. The run SHALL show the refusal and its cause. The system SHALL NOT start such a step with open network access.

#### Scenario: A provider without host allow-lists

- **WHEN** a step declares a non-empty `network.allow` and resolves to a provider that can only turn network access on or off
- **THEN** the step does not start and the run waits for a person, with a reason naming the provider

#### Scenario: A runner from before the capability

- **WHEN** the step would run on a runner that does not report support for network policies
- **THEN** the step does not start and the reason says the runner must be updated

### Requirement: Read-only stages keep their own environment

The system SHALL refuse a definition file that declares `secrets` or `network` for a read-only stage (triage, review, sentinel, scorer).

#### Scenario: Secrets declared for review

- **WHEN** the file declares `stages.review.secrets`
- **THEN** the file is invalid, with a message that read-only stages receive no secrets
