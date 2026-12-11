## ADDED Requirements

### Requirement: Every agent thread the factory starts has an explicit agent

Every agent thread the issue factory starts SHALL be started with an explicit provider, model
and effort decided by the factory, whether it is a flow step or one of the factory's own
stages: triage, the spec writer, review, pull request comment triage (of a run's pull request and
of a lane's finish pull request), the sentinel, lane sync, lane finish, the lane finish analysis
and the guided flow setup. An own stage SHALL resolve its agent from, in this order of
precedence, the factory's choice for that stage, the flow step's own options (triage, spec and
review), the project's defaults, then the factory default; the model SHALL be the
first one in that order that runs on the resolved provider, else that provider's default model.
The factory SHALL NOT start one of these threads without a provider and leave it to the runner.

#### Scenario: Comment triage uses the stage's choice

- **WHEN** the factory's choice for comment triage is `codex` with model `gpt-5.6-sol`, the project's default provider is `claude`, and a comment arrives on a run's pull request
- **THEN** the comment triage thread starts with provider `codex` and model `gpt-5.6-sol`

#### Scenario: Without a choice the project's defaults apply explicitly

- **WHEN** the factory has no choice for the sentinel and the project's defaults are `claude` / `sonnet`
- **THEN** the sentinel's thread is started with provider `claude` and model `sonnet` named in its launch

#### Scenario: A provider change does not inherit another provider's model

- **WHEN** the factory's choice for lane sync sets only provider `codex` and the project's default model is a Claude model
- **THEN** the lane sync thread starts with `codex` and Codex's default model

### Requirement: Factory members choose the agent of the factory's own stages

A member with `steer` on the project SHALL be able to set, for their factory, a provider, model
and effort per own stage, and SHALL NOT be able to set a permission mode or tool lists this way.
A choice SHALL be validated as a provider / model pair the system supports, for a stage the
factory has. The factory settings SHALL list every own stage, without validating the flow, with
the agent it resolves to, where that agent comes from, and whether the stage runs read-only.
A choice SHALL apply to the stage's next launch.

#### Scenario: A member picks the agent of lane finish

- **WHEN** a member sets lane finish to `claude` / `opus` / `high` and a lane is finished later
- **THEN** the finish agent's thread starts with `claude`, `opus` and effort `high`

#### Scenario: Own stages are listed without validating the flow

- **WHEN** a member opens the factory settings of a project
- **THEN** every own stage is listed with its resolved provider, model and effort before any flow validation

#### Scenario: An unknown stage is refused

- **WHEN** a client saves a choice for a stage id the factory does not have
- **THEN** the save is refused with a validation error

#### Scenario: A viewer cannot change stage agents

- **WHEN** a project member without `steer` saves stage agents
- **THEN** the save is refused with 403

### Requirement: A read-only stage never starts on a provider that cannot run read-only

Triage, the spec writer, review, comment triage, the sentinel and the lane finish analysis run
read-only, as do flow steps that run on their own thread. Such a stage SHALL only run on a provider that can be held to reading
(`claude`, `codex`). Saving a choice of another provider for a read-only stage SHALL be refused.
When a read-only stage resolves to another provider (for example from the project's defaults),
the factory SHALL NOT start its thread and SHALL NOT switch to another provider; it SHALL record
a failure reason that names the stage, the provider, and that a provider that can run read-only
must be chosen for it in the factory settings, and the settings SHALL show that problem on the
stage.

#### Scenario: Saving Antigravity for comment triage is refused

- **WHEN** a member saves provider `antigravity` for comment triage
- **THEN** the save is refused with a message that comment triage runs read-only and only `claude` and `codex` can

#### Scenario: A project default that cannot run read-only does not start the thread

- **WHEN** the factory has no choice for comment triage, the project's default provider is `antigravity`, and a comment on a lane's finish pull request needs triage
- **THEN** no thread is started, no other provider is used, and the failure names comment triage and the setting to change

#### Scenario: A writing stage may use any supported provider

- **WHEN** the project's default provider is `antigravity` and the factory has no choice for lane sync
- **THEN** the lane sync thread starts with `antigravity`

## MODIFIED Requirements

### Requirement: A factory's flow can be validated before a run

A member SHALL be able to validate a flow of their factory without starting a run. Validation
SHALL load the flow exactly as an admitted run would (default branch, prompt files, factory
checks, the factory's step overrides) and SHALL answer either the load error or a summary:
the flow's source and commit, and for each step its id, kind and, for agent steps, the
resolved options and thread. It SHALL also list step overrides that name no step of the flow.
Validation SHALL also resolve the agent of each of the factory's own stages and SHALL report,
as a problem of the flow, each read-only own stage whose resolved provider cannot run
read-only; such a flow is not proof-ready, so the factory cannot be enabled with it.
Validation SHALL NOT start a thread or touch the repository.

#### Scenario: A broken repository flow is reported

- **WHEN** a member validates a factory whose repository flow has a YAML syntax error
- **THEN** validation answers the parse error with its location, and no run or thread is created

#### Scenario: A valid flow is summarized

- **WHEN** a member validates the built-in `issue-to-merge`
- **THEN** validation lists its steps with their kinds, and for each agent step its resolved options and whether it continues the implementing thread

#### Scenario: A stale override is reported

- **WHEN** the factory has an override for step `review` and the validated flow has no step `review`
- **THEN** the summary lists the `review` override as unused

#### Scenario: A read-only own stage on the wrong provider blocks enabling

- **WHEN** the project's default provider is `antigravity`, the factory has no choice for the sentinel, and a member enables the factory
- **THEN** validation reports the sentinel's provider as a problem and enabling is refused until a provider that can run read-only is chosen for it
