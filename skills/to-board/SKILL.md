---
name: to-board
description: Draw a board in this funny thread — sequence diagrams, flows and notes the user sees live in the conversation. Use when a flow, a design or a change is easier to see than to read.
---

Draw a **board**: a page of diagrams and notes that funny shows in this thread, where whoever can see the thread watches it being drawn. You write it one block or one diagram unit at a time with a command; funny validates every edit and tells you what it refused.

This works only inside a funny thread. If `$FUNNY_ARTIFACT` is empty, say that this thread cannot draw boards (read-only and sandbox threads cannot) and stop.

## When to draw

- A request or data flow across components: a `sequence`.
- A decision procedure, a pipeline, states: a `flow_diagram`.
- The why around them: `markdown`, a `callout` for what must not be missed, a `section` to group.

Keep a board to one subject. Several subjects are several boards; each shows in the conversation where you made it.

## Commands

```sh
# A new board, optionally with its first blocks (a JSON list of blocks)
"$FUNNY_ARTIFACT" board create --title "<title>" [blocks.json]

# One edit (JSON), from a file or standard input
"$FUNNY_ARTIFACT" board edit <board-id> edit.json
echo '<edit json>' | "$FUNNY_ARTIFACT" board edit <board-id> -

# The board as it is now, written to board-<id>.json
"$FUNNY_ARTIFACT" board show <board-id> [--out <directory>]
```

Files must be inside the working directory. Every command prints the board's id and version; `create` lists each block's id, `edit` prints the id it wrote (and any unit written with it, such as the edge a new node brings). Use those ids as `targetId`, `parentId` and `afterId` in your next edits.

Draw in steps: create the board with its title and an intro, then insert each diagram, then add nodes or steps one at a time when the order matters. Each edit appears animated for the user.

If an edit is refused, the command prints why (an unknown actor key, a missing field, a kind funny boards do not hold). Fix that edit and send it again; the board did not change.

Funny boards do not quote code yet: no source anchors, `pins`, images or `whiteboard:` links. Put the code a step stands for in its `code` field, or explain it in `explanation`.

## Reference

<!-- board-reference:start (generated: bun run generate:board-skill) -->

### Blocks

Each block is one JSON object named by its `type`. Fields, with `?` for optional:

- markdown {markdown}
- code {text, language?, caption?}
- divider {}
- section {title, children: component[], defaultCollapsed?}
- callout {children: component[], title?, tone?: info|warning|danger|success}
- sequence {title, actors: {key: label}, steps: step[]}
- step {from, to (actor keys), label, style?: call|return|async, and exactly one of explanation (a string) or code: {text, language?}}
- flow_diagram {title, nodes: flow_node[] (1 to 100), edges: flow_edge[], description?, direction?: right|down}
- flow_node {key, label, description?, kind?: process|decision|terminal, link?: {from or to, label?, style?}}
- flow_edge {from, to (node keys), label?, style?: solid|dashed}

### Edits

- `{"type":"insert","content":<block>,"parentId"?,"afterId"?}`: a block at the end, after `afterId`, or inside `parentId` (a section, a callout, or a diagram for one of its units: a `step`, `flow_node` or `flow_edge`). A new flow node may bring its edge: `"link":{"from":"<key>"}`.
- `{"type":"replace","targetId":"<id>","content":<block>}`: a whole block or unit.
- `{"type":"update","targetId":"<id>","changes":{...}}`: some fields of a block or unit.
- `{"type":"move","targetId":"<id>","parentId"?,"afterId"?}`: a block or unit, elsewhere.
- `{"type":"remove","targetId":"<id>"}`: a block or unit.

<!-- board-reference:end -->
