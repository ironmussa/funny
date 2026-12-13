# Proposal

## Why

A discovery questionnaire for a client (Matt Pocock's `to-questionnaire` skill) is a Markdown file of often more than 100 questions, written in batches of about 50. Today the member copies it into a document or an external form tool, sends it, and copies the answers back. The client has no funny account and should not need one. funny already owns the thread where the questionnaire was written and the server the client's browser can reach, so it can turn the file into a link and bring the answers back to the agent without anyone retyping a question.

## What Changes

- **Artifacts.** A new server-owned entity: something a member makes in funny and hands to someone else. An artifact has a type; this change adds one, `form`. A member may have any number of artifacts, with or without a project; nothing ties an artifact to an agent provider.
- **Form artifacts from a questionnaire.** A form is made from a questionnaire's Markdown by a deterministic parser (no model reads or rewrites a question). Each batch of questions is its own form.
- **Links.** A form is answered through a link, `/f/<token>`: one link per respondent, unguessable, revocable, shown once when it is made. The respondent needs no account.
- **The form page.** One question per screen with progress, back, skip, and the question's "why this matters" as a hint. Every answer is saved when the respondent moves on, so the same link resumes where they stopped.
- **Answers.** The owner sees each link's progress and answers in an Artifacts view, and exports them as the questionnaire's Markdown with the answer stubs filled in.
- **From an agent, with no MCP tool.** The runner gives a thread's agent a `funny-artifact` command (`create <file.md>`, `answers <id>`). A `to-form` skill, loaded only when invoked, tells the agent to run it. Nothing is added to the tools every agent lists.

## Capabilities

### New Capabilities

- `form-artifacts`: artifacts and their ownership, making a form from a questionnaire, links, what a respondent may do with a link, how answers are stored and read, and how an agent makes a form and reads its answers.

### Modified Capabilities

<!-- none -->

## Impact

- **shared:** `contracts/artifacts.ts` (types, schemas, limits), `contracts/questionnaire-markdown.ts` (parser and answered-Markdown renderer); tables `artifacts`, `artifact_links`, `artifact_answers` (both dialects); data operations `data:create_form_artifact` and `data:get_artifact_answers`.
- **protocol:** two messages in `runner/v2/operations.proto` (additive).
- **api:** `artifacts` tRPC router and `ArtifactsPort`.
- **server:** migration, `services/artifacts/`, the `artifacts` port, public routes `/api/public/forms/:token` mounted before the session middleware with their own rate and body limits, data handlers.
- **runtime:** an agent API on the loopback listener (`/agent/artifacts`), a per-thread token and the `funny-artifact` shim, exported to agents that may use it.
- **client:** public form page at `/f/:token` rendered without a session, an `artifacts` single view, `data/artifacts/`, en/es/pt strings.
- **repo:** `skills/to-form/SKILL.md`.
