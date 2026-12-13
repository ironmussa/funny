# form-artifacts Specification

## Purpose

Lets a member turn a questionnaire into a link that a person without a funny account answers one question at a time, and brings the answers back as the questionnaire filled in.

## Requirements

### Requirement: Artifacts are typed and belong to their creator

The server SHALL store artifacts with a type, a title and type-specific content validated against that type's schema. `form` SHALL be the only type in this change. An artifact SHALL be visible and changeable only by the user who created it; any other user SHALL get "not found". An artifact MAY name a project the creator can view, and SHALL survive that project's deletion without it.

#### Scenario: Another user asks for an artifact

- **WHEN** a user requests an artifact created by someone else, by its id
- **THEN** the server answers 404 and reveals nothing about it

#### Scenario: Project the creator cannot view

- **WHEN** a user creates an artifact naming a project they have no role in
- **THEN** the server answers 404 and creates nothing

### Requirement: A form is made from a questionnaire without rewriting it

The server SHALL make a form from Markdown in the `to-questionnaire` layout with a deterministic parser: each `###` heading under a `##` theme is one question with its text unchanged, a `_Why this matters_` line is that question's hint, `Context` and `How to answer` are header fields, and a theme without questions is one open question. Questions SHALL keep document order and receive stable ids. A source with no question, more than 500 questions or more than 400,000 characters SHALL be refused with a message that says why.

#### Scenario: Batch of fifty questions

- **WHEN** a questionnaire with 50 `###` questions under 6 themes and a closing "Anything else?" is made into a form
- **THEN** the form has 51 questions in the same order with the same text, grouped under 7 themes

#### Scenario: File with no questions

- **WHEN** Markdown with no `##` theme is submitted
- **THEN** no artifact is created and the answer says the questionnaire has no questions

### Requirement: A form is answered through per-respondent links

Creating a form SHALL create one link and answer its path once. The owner SHALL be able to create further links (at most 50 per artifact), each with an optional label, and revoke a link. Only a hash of a link's token SHALL be stored. A revoked link and an unknown token SHALL get the same 404.

#### Scenario: Revoked link

- **WHEN** a respondent opens a link its owner revoked
- **THEN** the form is not shown and no answer can be saved, with the same response as for a token that never existed

### Requirement: A respondent needs no account and can resume

With a valid link and no session, a respondent SHALL be able to read the form, save an answer to one question at a time, and say they are done. Saved answers SHALL be returned when the link is opened again. An answer SHALL be refused when its question is not in the form or it is longer than 10,000 characters. An empty answer SHALL remove the saved one. Answers SHALL stay editable after the respondent is done, until the link is revoked. The routes SHALL be limited per address and per link and SHALL refuse bodies over 64 KB.

#### Scenario: Stopping halfway

- **WHEN** a respondent answers 20 of 50 questions, closes the page and opens the link the next day
- **THEN** the 20 answers are shown and the page opens on the first unanswered question

#### Scenario: Unknown question

- **WHEN** a request saves an answer for a question id the form does not have
- **THEN** it is refused and nothing is stored

### Requirement: The form shows one question at a time

The form page SHALL show an introduction, then one question per screen with its theme, its position among all questions and its hint, then a closing screen. The respondent SHALL be able to go back, skip a question and move on with the keyboard. An answer SHALL be saved when the respondent leaves its question; when saving fails the page SHALL stay on the question and offer a retry.

#### Scenario: Save fails

- **WHEN** the respondent moves on and the save request fails
- **THEN** the page stays on that question with the text intact and a retry

### Requirement: The owner reads answers and exports them

The owner SHALL see, per artifact, each link's label, whether it was opened or completed, and how many questions it answered, and SHALL be able to read a link's answers. The owner SHALL be able to export a link's answers as the questionnaire's Markdown with each answer under its question as quoted text.

#### Scenario: Export

- **WHEN** the owner exports a link with 3 of 5 questions answered
- **THEN** the Markdown has the 5 questions in order, 3 with quoted answers and 2 with empty stubs, and parsing it again yields the same 5 questions

### Requirement: An agent makes forms with a command, not a listed tool

The runner SHALL give the agent of an eligible thread a `funny-artifact` command that makes a form from a Markdown file inside the thread's working directory and prints its link, and that writes an artifact's answers to a file. The artifact SHALL be created as the thread's owner. Read-only and sandbox threads SHALL NOT get the command. The feature SHALL add no tool to the tools an agent lists. Answers SHALL reach the agent as a file, never as command output.

#### Scenario: Agent creates a form

- **WHEN** an agent in the owner's thread runs `funny-artifact create to-questionnaire-pricing.md`
- **THEN** an artifact owned by the thread's owner is created from that file and the command prints its id and link

#### Scenario: File outside the working directory

- **WHEN** the command is given a path that resolves outside the thread's working directory
- **THEN** it is refused and nothing is created

#### Scenario: Read-only thread

- **WHEN** a read-only thread's agent starts
- **THEN** its environment has no artifact command and no agent API token
