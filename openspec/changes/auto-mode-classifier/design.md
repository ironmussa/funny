# Design

## D1. No decision, instead of a second classifier call

The hook answers `{}` and Claude Code's permission flow goes on to its classifier. The alternative, funny calling a model itself, would repeat what the CLI does with the whole conversation at hand.

## D2. funny's own server is classified too

`mcp__funny__*` on `allowedTools` would let `funny_run_command` run what Bash may not. A list of harmless funny tools that skip the check would save a classifier call per use, but it is one more list to keep in step. It can be added if the delay is felt.

## D3. The standard tools are not listed

Claude Code already drops a bare `Bash` rule in auto mode, but not the others. With nothing listed, reading, editing in the checkout, writing outside it and `ls` still ran without a prompt on Opus 5.6, Sonnet 5.6 and Haiku 5.5, so the list adds nothing.

A user's saved rules are still read by the hook, before the classifier: they are the user's answer.

## D4. The card is answered on the live process

`canUseTool` waits on the same `ToolApprovals` queue as the asking modes. In the other modes it keeps the sentence the runtime turns into a card and a restart. A restart would lose the count of blocks and ask the model to repeat the call.

`askWhenAutoModeCannotCheck` is set, so where the check is missing (a gateway that drops it) a person is asked instead of every call being refused.

## D5. Read-only threads

They are decided by their own hook and sandbox whatever mode they store, so none of this applies to them.
