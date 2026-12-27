# Spec Delta

## MODIFIED Requirements

### Requirement: Incident banners

For each project with listed runs whose factory has an open incident (its base branch turned red after a factory merge), the factory view SHALL show a banner above the layouts with the repository and branch, what the sentinel found (the merge it points at and the revert it opened, or why it could not name one), and the action to close the incident, with the same behavior and capability checks as the project settings. While the failure is being checked again, the banner SHALL instead name the checks being re-run and say whether the factory keeps working or is paused meanwhile, and SHALL offer the close action only when it is paused. With no open incident there SHALL be no banner.

#### Scenario: A paused factory

- **WHEN** a project's factory has an open incident pointing at pull request 34 with revert pull request 50
- **THEN** the factory view shows a banner naming the repository and branch, linking to pull requests 34 and 50, with the close action

#### Scenario: Checked again while the factory works

- **WHEN** `test (client)` is being re-run and it had passed on the same commit
- **THEN** the banner says that `test (client)` is running again and that the factory keeps working, with no close action

#### Scenario: Checked again while the factory is paused

- **WHEN** a failed check with no earlier pass is being re-run
- **THEN** the banner says that no new issue starts until the re-run ends, with the close action
