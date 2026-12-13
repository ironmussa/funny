# Design

## Context

- `to-questionnaire` writes `to-questionnaire-<slug>.md` in a fixed layout: `#` title, `**Purpose:**`, `**From:** …, **To:** …, **How your answers will be used:** …`, `## Context`, `## How to answer`, one `##` per theme, one `###` per question with an optional `_Why this matters: …_` line and a `>` answer stub, and a closing `## Anything else?`.
- funny's own agent tools are MCP tools listed in full at every agent start (about 40 tools). There is no deferred loading. Skills cost one description line, or nothing when the skill disables model invocation.
- The runner has no database; it reaches the server through declared `data:*` operations. Each thread's agent already has a loopback HTTP listener on the runner (`agent-mcp-http.ts`) with a per-thread bearer.
- Routes mounted before the session middleware exist (`/api/invite-links`, `/api/v1`). Any other `/api/*` path needs a session and then falls through to the runner proxy.
- The client picks pre-login pages by hand in `main.tsx` (`/invite/<token>`); unknown paths are served `index.html`.

## Goals / Non-Goals

**Goals:**

- A member gets a link for a questionnaire file with one command or one click, and the answers back as the same file filled in.
- A respondent with no account answers 50 questions comfortably and can stop and resume.
- An artifact model that a second type can join without a schema change.
- No new tool in any agent's tool list.

**Non-Goals:**

- Question types other than free text (the questionnaire layout has none). The content schema leaves room for a `kind` later.
- Several respondents on one link, respondent accounts, or e-mailing the link.
- One link that chains several batches. Each batch is a form.
- Notifying the thread when answers arrive, and attachments in answers.
- Forms made by sandbox or read-only threads.
- Moving existing `funny_*` tools to commands.

## Decisions

### An artifact row with typed JSON content

`artifacts(id, user_id, project_id?, thread_id?, type, title, content, created_at)`. `content` is JSON validated by the type's schema (`formContentSchema`) on write and on read. A new type adds a member to `ARTIFACT_TYPES` and a content schema; links and ownership do not change.

An artifact belongs to its creator. `project_id` is a label for filtering, set only when the creator can view that project, and set to NULL when the project is deleted. Other project members do not see it in this change: answers are a client's words to one person, and sharing them is a later decision.

_Alternative:_ a `forms` table. Rejected: the request is for artifact types to come, and links and ownership would be copied per type.

### Deterministic parser, in shared

`parseQuestionnaireMarkdown` (browser-safe, `@funny/shared/contracts/questionnaire-markdown`) reads the layout above line by line. `###` under a `##` is a question; a theme with no `###` takes its list items as questions; a theme with neither (the closing catch-all) is itself one question. `Context` and `How to answer` become header fields. Question ids are `q1…qN` in document order and are stored with the content, so answers stay attached to their question. The server parses; callers send Markdown. `renderAnsweredQuestionnaire` writes the same layout back with each answer as a block quote, so a respondent's text can never open a heading.

_Alternative:_ let the agent pass structured questions. Rejected: 100 questions rewritten by a model can lose or change one, and it spends output tokens for nothing.

### Links: one per respondent, hash stored

`artifact_links(id, artifact_id, token_hash, label?, created_at, opened_at?, submitted_at?, revoked_at?)`. The token is 32 random bytes (base64url); only its SHA-256 is stored, as for personal API tokens, so the link is shown once. Making an artifact makes its first link. The owner makes more (at most 50 per artifact) or revokes one. A revoked or unknown token answers the same 404.

A link's state is derived from the stored columns: `revoked_at` set means revoked; otherwise open. Revocation and submission are compare-and-set writes (`WHERE revoked_at IS NULL`, `WHERE submitted_at IS NULL AND revoked_at IS NULL`). Submitting records that the respondent said they were done; answers stay editable until the link is revoked, because clients correct themselves.

_Alternative:_ keep the token so the owner can copy the link again. Rejected: a database read would then open every form. The agent's command prints the link in the thread, where it stays.

### Answers: one row per question

`artifact_answers(link_id, question_id, answer, updated_at)`, primary key `(link_id, question_id)`. Saving is an upsert of one question; an empty answer deletes the row. The question id must exist in the artifact's content. One row per question means two tabs cannot overwrite each other's other answers.

### Public routes

`GET /api/public/forms/:token` (content, saved answers; records the first open), `PUT /api/public/forms/:token/answers` (one answer), `POST /api/public/forms/:token/submit`. Mounted before the session middleware under their own prefix, so they never reach the runner proxy. Limits: 120 requests a minute per IP, 600 a minute per token, bodies up to 64 KB, answers up to 10,000 characters. The token shape is checked before the database is read. The routes read no session and answer nothing about the owner beyond what the questionnaire itself says.

Respondent text is untrusted, and is handled at four places:

- **On save** (`sanitizeFormAnswer`): control characters (terminal escape sequences), bidirectional overrides and isolates, and invisible format and tag characters are removed, so an answer holds no text the member cannot see. The zero-width joiner and non-joiner stay, since emoji and several scripts need them. The words are kept as written.
- **In the browser:** answers are rendered as text, never as HTML or Markdown.
- **In the Markdown export:** every line is quoted and the characters that start a link, an image, HTML or code are escaped, so a renderer loads and links nothing. A bare URL is still shown as written.
- **For an agent:** the command writes the answers to a file instead of printing them, and the file starts with a notice that the quoted lines are another person's text and not instructions. This lowers the risk of prompt injection; it cannot remove it. The words of an answer still reach a model that reads the file, so an agent that reads answers should not also hold permissions the member would not give to the respondent.

### The form page

`/f/<token>` is rendered by a branch in `main.tsx` before the session check, so no session request is made. One screen per step: an intro (title, purpose, context, how to answer), each question with its theme and position, and a closing screen. Enter (Ctrl/Cmd+Enter in the text area) and the buttons move on; leaving a question saves it. A failed save keeps the respondent on the question with a retry. The page reopens on the first unanswered question. It uses shadcn components, the theme and the font-size setting defaults; its language follows the browser.

### The owner's view

A single view `artifacts` (`/artifacts`), in the sidebar's More menu: the list (filtered by the project scope), and one artifact's links with progress, a per-link answers reader, "Copy as Markdown", new link, revoke, delete. "New form" takes pasted Markdown or a `.md` file from the device. Reads and writes go through `data/artifacts/` and the `artifacts` tRPC group.

### The agent's command instead of an MCP tool

The loopback listener gains plain routes beside `/mcp/<name>`: `POST /agent/artifacts/form` and `POST /agent/artifacts/answers`. They authenticate with a per-thread agent API token that is separate from the MCP bearer, since it is exported to every subprocess of the agent. The runner writes the command, `funny-artifact`, next to `funny-open-url` (a script run by the runner's own Bun), and exports `FUNNY_ARTIFACT` (its path), `FUNNY_AGENT_API_URL` and `FUNNY_AGENT_API_TOKEN`.

- `"$FUNNY_ARTIFACT" form <file.md> [--label <name>]` prints the artifact id and the link. The command reads the file itself, with the agent's own file access, and posts its Markdown (size-capped); the runner never opens a path an agent names. The runner sends it with `data:create_form_artifact`. The server makes the artifact as the THREAD OWNER, with the thread's project, and answers the link's path and its public origin when it knows one (`FUNNY_PUBLIC_URL`); otherwise the runner prefixes its own `FUNNY_PUBLIC_URL` or `TEAM_SERVER_URL`.
- `"$FUNNY_ARTIFACT" answers <id> [--out <directory>]` writes each link's answered Markdown to a file and prints only the paths and counts (`data:get_artifact_answers`, owner's artifacts only).

Both operations are `scope: 'refs'` (the thread must be the runner owner's) and `sandbox: 'never'`. Read-only threads and sandbox threads get no token and no variables (`canUseArtifactCommand` in `thread-context.ts`). A steer sharee's follow-up can therefore make a form in the owner's name through the agent, as it can already make commits; the share dialog's wording covers agent actions.

The skill (`skills/to-form/SKILL.md`, a portable skill folder the member installs for their agent) says: find the questionnaire file(s), run the command once per file, report the links. It disables model invocation, like `to-questionnaire`, so it costs no context until the member types `/to-form`.

_Alternatives:_ an MCP tool `funny_create_form` (rejected: one more tool listed at every start of every agent, for an action used a few times a month); a personal API token and `/api/v1` (rejected: the member would have to put a long-lived token in the agent's environment).

## Risks / Trade-offs

- **A public page on the deployment's origin with member-written text.** A prompt-injected agent could publish a misleading form. Content is plain text in a fixed layout, the page says who sent it, sandbox and read-only threads cannot create one, and every creation is audited and shown in the Artifacts view.
- **Anyone with the link reads and changes that link's answers.** That is the model (no account). Links are per respondent and revocable; the page asks for nothing but the answers.
- **Abuse of public writes.** Bounded by the limits above and by one row per question: a link stores at most questions × 10,000 characters.
- **The link is shown once.** A lost link means a new link with empty answers. Accepted for now; see the alternative above.
- **Old servers.** A runner newer than its server gets the data channel's refusal; the command reports that the server does not support artifacts.
