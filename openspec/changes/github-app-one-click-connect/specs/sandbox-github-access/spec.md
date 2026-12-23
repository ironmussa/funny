# Spec Delta

## MODIFIED Requirements

### Requirement: An admin connects the deployment's GitHub App from funny

An admin SHALL be able to create and connect a GitHub App for the deployment from funny, for a personal account or an organization, without handling the private key or having a personal access token: funny SHALL send the admin to GitHub with a pre-filled App manifest, and on return SHALL exchange GitHub's one-time code for the App's credentials, store its private key and client secret encrypted, and continue with installing the App and authorizing the admin's account. Started from a project, funny SHALL propose the account that owns its repository. The proposed App name SHALL be unlikely to be taken on GitHub. The callback SHALL only be accepted for a manifest flow an admin started on this server. Server variables, when set, SHALL take precedence over the stored App. The private key and the client secret SHALL never be returned by any API.

#### Scenario: Connecting a new App

- **WHEN** an admin clicks Connect GitHub, chooses an organization, and confirms the pre-filled App on GitHub
- **THEN** funny stores the App (ID, slug, owner, encrypted key and client secret) and sends the admin on to install it on selected repositories

#### Scenario: Started from a project

- **WHEN** an admin starts from a project whose repository belongs to an organization
- **THEN** funny proposes that organization without asking for a token or a name

#### Scenario: Two installs on localhost

- **WHEN** two people each connect a funny that runs on localhost
- **THEN** the App names proposed to them differ

#### Scenario: The App cannot be installed on the repository's account

- **WHEN** the App is private and the repository belongs to another account than the App's
- **THEN** funny says so and links to the App's settings on GitHub to make it public

#### Scenario: A forged or replayed callback

- **WHEN** the callback arrives without the state of a flow an admin started on this server, or with a state already used or expired
- **THEN** funny refuses it and stores nothing

#### Scenario: Non-admins

- **WHEN** a user who is not an admin opens the GitHub App settings or calls their API
- **THEN** they are refused, and can still connect their own account

#### Scenario: Configured through server variables

- **WHEN** `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` are set
- **THEN** funny uses that App, shows its source as the environment, and does not offer to connect another

#### Scenario: One public App for a hosted server

- **WHEN** the App's client ID and client secret are also set in server variables
- **THEN** each user connects by authorizing that App and choosing their repositories, without an admin

#### Scenario: An App connected before connections existed

- **WHEN** the stored App has no client secret
- **THEN** personal access tokens keep working, and an admin is told how to turn on Connect GitHub for users

#### Scenario: Disconnecting

- **WHEN** an admin disconnects the stored App
- **THEN** its stored credentials and every user's connection through it are deleted, sandboxes stop receiving GitHub tokens, and funny links to deleting the App on GitHub
