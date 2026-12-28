# Proposal

## Why

Nobody looks at the whole app regularly. A view that throws in the console, a dialog cut off in Portuguese or a screen that stays empty is found by a person who trips on it. The idea was an automation whose agent walks through the app with the browser and opens issues.

It does not fit what an automation is today:

- **An automation with a check runs a read-only agent**: no network, no MCP server, so no browser. That is what lets it read untrusted findings and still open public issues.
- **An automation without a check does get the browser tools**, but it has no shell, so it cannot start an instance of the branch. What it could open is the member's own funny or production, signed in as the member, with real threads, projects and buttons that delete.
- **It could not open issues either**: `issues` needs a `check`.

Giving the read-only agent a browser would break the first rule for every automation.

## What Changes

The walk becomes a program, and the agent judges what it saw:

- **A tour that is a script, not an agent.** A Playwright spec opens every view, every settings page and every dialog of a list, on an instance with made-up data, in both themes, the three languages and two sizes. It records what is wrong by itself: console errors, failed requests, text that is cut off, keys shown in place of texts, accessibility problems of the open page, and screens that stay empty.
- **It runs at night in `e2e-nightly.yml`**, as one more part, and uploads its record and its screenshots.
- **An ordinary automation, `app-tour`, reads the record**, as `failing-e2e` does, and proposes issues. No new permission, no new kind of automation.
- **The list cannot go stale**: a test compares it with the views (`lib/views/registry.ts`), the tools (`TOOLS`) and the settings pages, and fails when one is missing.

A later, separate step may let an agent explore (see design D5). It is not part of this change.

## Capabilities

### New Capabilities

- `automation-app-tour`: what the nightly tour visits, what it records, and what becomes a finding.

## Impact

- **CI:** one more part of the nightly run. Pull requests do not run it.
- **Code:** `e2e/tour/`, `scripts/app-tour.ts`, `.funny/automations/app-tour.yaml`. No code of the server, the runner or the client changes.
- **Dependencies:** `@axe-core/playwright`, for development only.
- **Depends on** `e2e-nightly.yml` having run on `master`.
