# Design

- **D1. The asking runner's scope is the only check approval replaces.** Owner, `steer` on the project,
  thread source and lineage, steer shares and the hourly limits are decided before the owner is asked
  (what is refused anyway never becomes a card) and again when they approve.
- **D2. Only a browser session approves.** `approve` is an owner tRPC procedure. No runner data
  operation reaches it, or an agent could approve itself.
- **D3. What was shown is what starts.** The row is never edited, and the card reads it, not the call's input.
- **D4. A start is never repeated.** `pending → starting` is a compare-and-set. A start that is known to
  have failed goes back to `pending` with its reason. One the server lost (30 minutes in `starting`)
  becomes `failed`, and the agent and the user are told it may be running.
- **D5. Runners from before the change work.** The server's answer is an error whose message carries a
  `thread_request: <id>` line, which is what the card reads. An old runner prints it as an error.
- **D6. The prompt is plain text on the card**, so nothing in it can be hidden by rendering.

## Rejected

- Allowing it between any two runners of one owner: it ends the isolation between a user's runners.
- A per-project "accept threads from my other runners" setting: possible later, on top of this.
