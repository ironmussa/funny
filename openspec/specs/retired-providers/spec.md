# retired-providers Specification

## Purpose

Keeps the history and saved settings of a removed provider usable without running them on another provider.

## Requirements

### Requirement: Threads of a retired provider

The system SHALL keep a retired provider's threads readable under its name and MUST refuse every start of one with a reason the thread shows. It MUST NOT run it on a different provider.

#### Scenario: Follow-up on a Gemini thread

- **WHEN** the user sends a message in a thread whose provider is `gemini`
- **THEN** the start fails saying Gemini is no longer part of funny, and no agent process is created

### Requirement: Saved settings that name a retired provider

The system SHALL ignore a project default that names a retired provider and read a helper-model setting that names it as not chosen.

#### Scenario: Project default

- **WHEN** a project's saved default provider is `gemini`
- **THEN** new threads take funny's default provider and model

### Requirement: A retired id stays taken

An installed external provider MUST NOT register under a retired provider's id.

#### Scenario: External manifest

- **WHEN** a manifest with id `gemini` is installed
- **THEN** it is refused
