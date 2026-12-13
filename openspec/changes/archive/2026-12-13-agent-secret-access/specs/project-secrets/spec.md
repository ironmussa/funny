# Spec Delta

## MODIFIED Requirements

### Requirement: Values are write-only

No response to a browser or API client SHALL contain a secret's value. Listing SHALL return, for each secret, its name, scope, description, sandbox availability, who last changed it and when.

#### Scenario: Listing after saving

- **WHEN** a member saves a secret and then lists the project's secrets
- **THEN** the secret appears with its name and metadata and without its value

#### Scenario: Changing sandbox availability without retyping the value

- **WHEN** a member changes only a secret's sandbox availability
- **THEN** the stored value is kept

#### Scenario: Opening a stored secret to replace it

- **WHEN** a member opens a stored secret in the settings UI
- **THEN** the value field is empty, and saving it empty keeps the stored value

## ADDED Requirements

### Requirement: Secrets carry an optional description

A secret SHALL be able to carry a description of at most 300 characters on one line, saved and changed with the same capability as its value. Changing only the description SHALL keep the stored value.

#### Scenario: Describing a secret

- **WHEN** a member saves `STRIPE_KEY` with the description "Stripe test key for the billing tests"
- **THEN** listing returns that description with the secret

#### Scenario: Description too long

- **WHEN** a member saves a description longer than 300 characters or with a line break
- **THEN** the request is refused and nothing changes

### Requirement: Agents are told the names of the secrets they receive

At each agent start that delivers project secrets, the agent's system prompt SHALL list the name and description of every secret delivered to that start, and no other, and SHALL tell the agent to use them by name and not to print them. The system prompt SHALL NOT contain a value. A start that delivers none SHALL have no such list.

#### Scenario: Secrets delivered

- **WHEN** an agent starts with `STRIPE_KEY` and `DATABASE_URL` in its environment
- **THEN** its system prompt names both, with their descriptions, and contains neither value

#### Scenario: Sandbox start leaves a secret out

- **WHEN** a sandbox agent starts and `DATABASE_URL` has sandbox availability off
- **THEN** the system prompt does not name `DATABASE_URL`

#### Scenario: Description holding instructions

- **WHEN** a description contains text that reads like an instruction to the agent
- **THEN** it appears inside the delimited list as the secret's description and nowhere else in the system prompt
