# Windows sandbox trial

Answers the five questions of design D7 in `openspec/changes/sandbox-desktop-variants` on real
InstaBox Windows machines, which it creates and deletes. Run it in your own terminal, with your own
key: no agent needs to see it.

```bash
cd spikes/windows-sandbox && bun install
read -rs INSTABOX_API_KEY && export INSTABOX_API_KEY   # paste the key, press Enter
bun run.ts --yes
```

- It needs the Pro plan and a key that can read, write and delete machines and images.
- Two machines run, one after the other: less than 0.50 USD.
- Question 4 (Claude Code) needs a Claude credential. Export it and add
  `--claude-credential ANTHROPIC_API_KEY` (or `CLAUDE_CODE_OAUTH_TOKEN`): the name, never the
  value. It is sent to the trial's machine.
- `--ref <branch>` tries another branch than `master`; `--out <file>` moves the results.
- Ctrl+C deletes what was created. InstaBox also deletes each machine by itself after two hours; a
  snapshot has no such limit, so check the dashboard if the script says something was not deleted.
