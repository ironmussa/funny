# Proposal

## Why

Auto mode is offered as "Claude's classifier guards each tool call". It does not: in funny it runs every call, exactly as Auto Edit does. Checked with Claude Code 2.1.357 and a rule that always blocks `curl … | bash`:

| Start                                                                         | Result                                       |
| ----------------------------------------------------------------------------- | -------------------------------------------- |
| funny's pre-tool hook answers `allow` (today)                                 | the script ran; an MCP `publish_release` ran |
| the hook gives no decision, Bash on `allowedTools`                            | blocked                                      |
| the hook gives no decision, the MCP server on `allowedTools` as `mcp__rel__*` | ran                                          |
| the hook gives no decision, the server not listed                             | blocked                                      |

So two things skip the classifier: an `allow` from the hook, and an entry of `allowedTools`. funny gave both to every call.

## What Changes

- In auto mode the pre-tool hook gives no decision on a call that no saved rule and no approval decided. Denials (tool policy, a denied shell, a saved rule) are as before.
- In auto mode nothing is pre-approved through `allowedTools`: no standard tool and no MCP server, funny's own included, since `funny_run_command` is a shell.
- When the classifier hands a call to a person (after three blocks in a row, or when it could not check), funny shows the approval card and the answer reaches the live process. The agent is not restarted.
- The issue factory still refuses `auto` on a step. Its message gives the real reason: after several blocks the agent waits for a person, and the factory does not notice a step's thread that waits.

## Capabilities

### New Capabilities

- `agent-auto-mode`: who decides a tool call of a thread in auto mode.

### Modified Capabilities

- None. `issue-factory` already refuses `auto`; only the message changes.

## Impact

- `packages/core/src/agents/claude-tool-gate.ts`, `sdk-claude.ts`.
- `packages/server/src/services/factory/flow/factory-flow-validation.ts` (message).
- **Behaviour users will notice:** an agent in Auto Mode can now be refused a call. It reads the refusal and takes another way or asks. Auto Edit is unchanged.

## Non-goals

- Changing the default mode, which stays Auto Edit.
- Auto mode in factory steps. It needs the factory to notice a waiting step first.
- Showing the classifier's reason on the card. The refused calls before it show it in the conversation.
