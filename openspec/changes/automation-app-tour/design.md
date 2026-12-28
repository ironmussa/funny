# Design

## Context

- An automation's agent is read-only when it has a check: it has no network and no MCP server (`read-only threads` in CLAUDE.md). Without a check it is an ordinary thread with `AUTOMATION_DISALLOWED_TOOLS` (`Edit`, `Write`, `Bash`, `NotebookEdit`), which `offersBrowser` gives the browser.
- `e2e-nightly.yml` already builds the app, starts it with an empty database and runs the browser tests in four parts. `scripts/failing-e2e.ts` reads their reports with the member's `gh`.
- The static accessibility rules (`scripts/accessibility.ts`) and the static search of texts (`scripts/untranslated-texts.ts`) do not see contrast, the order of the focus, nor a text put together in a variable.

## Goals / Non-Goals

**Goals:** see every screen of the app once a night, find what a program can tell is wrong, and give the agent facts it can check in the code.

**Non-Goals:** judging whether a screen is pretty; comparing screenshots pixel by pixel; walking production; an agent that clicks on its own.

## Decisions

### D1. A program walks; the agent judges

The walk is the same each night, so a finding that is gone is fixed and one that is back is a regression. An agent that walks finds other things each time: the store of findings, which tells new from known by an `id`, would be useless.

Alternative: give the browser to the read-only agent, limited to one address. Rejected for now: the browser runs outside the agent's sandbox, on the member's runner, with their profile and sign-ins.

### D2. Made-up data

The tour seeds an instance through the fixtures of `e2e/`: two projects, threads in each status, a diff, a comment, an automation. The screens that need GitHub or a model are visited in the state they have without them. That state is a screen too, and the one a new person sees.

### D3. What is a finding

| Finding                               | How it is told                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| `tour-error:<screen>:<message>`       | an exception or a `console.error`, through `public-text.ts` and with its times taken out |
| `tour-request:<screen>:<route>`       | an answer of 500 or more, a request that failed with no answer, or one that never ended  |
| `tour-key:<key>`                      | a visible text with the form of a key (`section.name`)                                   |
| `tour-cut:<screen>:<test id>`         | a control whose text does not fit, by language and size                                  |
| `tour-a11y:<screen>:<rule>:<test id>` | axe on the open page, only the rules that the linter cannot check                        |
| `tour-empty:<screen>`                 | the main area has no text and no control two seconds after it settled                    |

A screen is named by its view or page and never by its text, so a new wording is not a new finding.

### D4. The list of screens

`e2e/tour/screens.ts` names each screen and how to open it. A unit test compares it with the registries of the client. A screen can be left out only with a reason in the list.

### D5. An agent that explores, later

If the tour turns out to miss what matters, an exploring agent needs three things that do not exist:

1. an instance of the branch started by funny before the agent, not by the agent, on ports of its own, with made-up data;
2. a browser tied to that address alone, with an empty profile, that funny enforces and not the prompt;
3. a separate kind of result, a private report, since its findings have no stable `id`.

A `desktop` sandbox (`runs_in: sandbox`) would give 1 and most of 2, because the machine has none of the member's sessions. It is paid on each run. That is a decision for a person, with the results of some weeks of the tour in hand.

## Risks / Trade-offs

- **Noise on the first night** → `max_open: 3`, and the agent groups by cause.
- **A slow night** → the tour is a part of its own; a screen that takes over 15 seconds is recorded and left.
- **Screenshots in a public repository's artifacts** → the data is made up, and the tour never signs in to anything.

## Open Questions

- Which sizes: a laptop and a phone, or also the desktop app's window?
- Should a finding of the tour hold a merge one day? This change says no.
