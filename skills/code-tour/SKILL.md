---
name: code-tour
description: Build and publish a structured, interactive PR / Code Code Tour in funny with guided steps, real file:line references, risks/callouts, Mermaid diagrams, and clickable SVG flow graphs.
---

Create or update the active thread's **Code Tour** in funny so the reviewer can walk through the changes step by step with inline diffs, direct jumps to `Changes`, interactive diagrams, and persisted review progress.

This works inside any writable funny thread where `$FUNNY_CODE_TOUR` is set.

## How to build a high-signal codeTour

1. **Inspect the actual diff first** (`git status`, `git diff --stat`, `git diff`, or `gh pr diff <number>`). Never invent file paths or line numbers — verify exact repository-relative paths and 1-indexed line numbers in the current working tree.
2. **Order steps for a human reviewer**, not alphabetically:
   - Start with the domain/contract/schema change,
   - Then backend/service/API logic,
   - Then UI/client wiring,
   - Finish with tests and configuration.
3. **Include interactive diagrams** where they clarify architecture or control flow:
   - `overviewFlow` / `step.flow`: interactive SVG directed graph where every node can carry a `ref` (`{ path, startLine, endLine }`). Clicking a node in funny opens its code directly.
   - `overviewMermaid` / `step.mermaid`: Mermaid sequence, state, or flowchart diagram when sequence timing or state transitions matter.
4. **Surface real risks & callouts** (`critical`, `warning`, `info`) for edge cases, migrations, auth checks, concurrency, or breaking changes.
5. **Write the JSON document** and publish it with:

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
      "title": "Backfill runs on boot",
      "detail": "Verify migration 194 completes quickly on large tables.",
      "ref": { "path": "src/db/migrate.ts", "startLine": 120 }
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

To check current reviewer progress on an existing codeTour:

```sh
"$FUNNY_CODE_TOUR" show
```
