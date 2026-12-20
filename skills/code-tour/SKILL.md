---
name: code-tour
description: Build and publish a structured, token-efficient PR / Code Review Tour in funny with guided steps, real file:line references, single-pass 6-axis review findings, clickable SVG flow graphs, and Mermaid diagrams.
---

Create or update the **Code Tour** for a branch or PR in funny so the reviewer gets both a guided visual tour and a high-signal, single-pass code review.

This works inside any writable funny thread where `$FUNNY_CODE_TOUR` is set.

## Token-efficient single-pass workflow

Do the entire review in **one pass** without spawning subagents or re-reading unchanged files:

1. **Scope the diff cleanly first** (skip lockfiles, generated files, and build outputs to save tokens):

   ```sh
   git status --short
   git diff --stat <base>...HEAD
   git diff --unified=3 <base>...HEAD -- . ':!bun.lock' ':!package-lock.json' ':!pnpm-lock.yaml' ':!*.pb.ts' ':!*.generated.*' ':!**/generated/**' ':!dist/'
   ```

   (For uncommitted changes, omit `<base>...HEAD`; for a PR, use `gh pr diff <number>`.)
   Read extra file lines **only** when a hunk needs surrounding context to verify a suspected bug or exact 1-indexed line number. Never invent paths or line numbers.

2. **Audit the diff in one pass across 6 review axes** (adapted from `pr-review-toolkit`, without multi-agent overhead):
   - **Correctness & repo rules:** Logic bugs, race conditions, auth/ownership/permission gaps, migration hazards, and violations of `AGENTS.md` / `CLAUDE.md`.
   - **Silent failures & error handling:** Swallowed exceptions, empty `catch` blocks, misleading fallbacks, missing resource cleanup, or wrong error status codes.
   - **Test coverage gaps:** New branches, edge cases, or error paths introduced in the diff that lack automated tests.
   - **Type & contract integrity:** Unsafe casts, widened/loose types, missing boundary validation, or states that can become invalid.
   - **Comment / doc drift:** Updated logic whose comments, docstrings, or schemas now contradict behavior.
   - **Simplicity & maintainability:** Dead paths, unnecessary indirection, or avoidable duplication introduced by the diff.

3. **Apply a strict signal-to-noise gate:**
   - Only emit `critical` or `warning` findings when you have concrete evidence at a verified `path:startLine-endLine` in the diff.
   - Skip style nitpicks, formatting, speculative "what-ifs", and pre-existing issues in untouched code.
   - Use **`critical`** for security/auth bypasses, data loss, crashes, or broken production invariants.
   - Use **`warning`** for real bugs, race conditions, silent failures, missing tests on risky logic, or brittle contracts.
   - Use **`info`** for architectural notes, intentional trade-offs, or verified invariants (displayed separately as `notes`, not `risks`).

4. **Order guided steps for a human reviewer**, not alphabetically:
   - Domain / contracts / DB schema & migrations
   - Backend / service / API logic
   - UI / client wiring
   - Tests & configuration
     Keep each step summary concise (1–3 sentences) and attach only the highest-signal `refs`.

5. **Include focused visual diagrams:**
   - `overviewFlow` (5–10 key nodes): interactive SVG directed graph where each node carries a real `ref` (`{ path, startLine, endLine }`) so clicking jumps straight to code.
   - `overviewMermaid` or `step.mermaid`: include **only** when sequence timing or state transitions genuinely add clarity.

6. **Publish and clean up:**
   ```sh
   "$FUNNY_CODE_TOUR" save <path-to-code-tour.json> [--thread <target-thread-id>]
   ```
   Pass `--thread <target-thread-id>` when running in a dedicated Code Tour thread so the tour publishes directly into the source thread's Code Tour panel. You can also pipe JSON on stdin via `"$FUNNY_CODE_TOUR" save -`. Delete any temporary JSON file after publishing so the working tree stays clean.

## JSON schema

```json
{
  "title": "Short PR / change title",
  "summary": "2-4 sentence overview of what changed and why.",
  "baseBranch": "main",
  "headBranch": "feat/example",
  "prNumber": 123,
  "overviewFlow": {
    "title": "End-to-end data flow",
    "direction": "LR",
    "nodes": [
      {
        "id": "entry",
        "label": "API Route",
        "sublabel": "POST /orders",
        "kind": "entry",
        "ref": { "path": "src/routes/orders.ts", "startLine": 18, "endLine": 42 }
      },
      {
        "id": "svc",
        "label": "Order Service",
        "kind": "process",
        "ref": { "path": "src/services/orders.ts", "startLine": 10 }
      }
    ],
    "edges": [{ "from": "entry", "to": "svc", "label": "validate & create", "style": "solid" }]
  },
  "overviewMermaid": {
    "title": "Request sequence",
    "chart": "sequenceDiagram\n  Client->>API: POST /orders\n  API->>DB: insert"
  },
  "risks": [
    {
      "id": "risk-1",
      "severity": "warning",
      "title": "Non-atomic upsert on unique key",
      "detail": "Concurrent requests can collide on UNIQUE(thread_id); wrap in a transaction or ON CONFLICT DO UPDATE.",
      "ref": { "path": "src/services/orders.ts", "startLine": 42, "endLine": 68 }
    }
  ],
  "steps": [
    {
      "id": "step-contracts",
      "title": "Define request and response schema",
      "summary": "Explain what changed and what the reviewer should check.",
      "category": "architecture",
      "refs": [
        { "path": "src/contracts/orders.ts", "startLine": 1, "endLine": 65, "label": "orderSchema" }
      ],
      "callouts": [
        {
          "id": "c-1",
          "severity": "info",
          "title": "Strict parsing enabled",
          "detail": "Unknown keys are rejected at the API boundary."
        }
      ]
    }
  ]
}
```

Allowed values:

- `category`: `"architecture" | "logic" | "data" | "ui" | "security" | "test" | "config"`
- `severity`: `"info" | "warning" | "critical"`
- `node.kind`: `"entry" | "process" | "data" | "decision" | "risk" | "external"`
- `edge.style`: `"solid" | "dashed"`
- `direction`: `"LR" | "TD"`

To check current reviewer progress on an existing Code Tour:

```sh
"$FUNNY_CODE_TOUR" show [--thread <target-thread-id>]
```
