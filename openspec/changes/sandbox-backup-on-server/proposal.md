## Why

A sandbox's disk is the only place its uncommitted work exists. funny copies that work to the hidden ref `refs/funny/backup/<threadId>` of the thread's GitHub repository, but only when the repository is private: anyone who can read a repository can fetch the ref. On a public repository nothing is copied, every thread shows "The work could not be copied to GitHub", and losing the machine loses the work. The only way out today is to publish unfinished work.

The server already has a persistent data directory (in production, a 5 GB volume). It can keep these copies privately.

## What Changes

- When the thread's repository is public, or funny cannot tell, the sandbox's runner sends the copy to the server, which keeps it encrypted in its data directory.
- The copy holds only what the repository's default branch does not have, so it is normally small.
- A new sandbox for a thread whose machine was lost gets the newest copy, from the server or from GitHub.
- Limits per copy, per user and in total, and a minimum of free disk, protect the server. An admin changes them in Preferences, which also shows the space in use. A refused copy leaves the previous one in place and shows a card in the thread.
- When a server copy exists and cannot be restored, the owner can choose to continue without it.
- A server copy is deleted as soon as its thread is archived or deleted.

Not changed: private repositories keep copying to GitHub; "Copy work to a public repository" keeps its meaning, off by default; what a copy holds and when it is made; how long a copy on GitHub is kept.

Non-goals: object storage, several copies per thread, copies of threads that do not run in a sandbox.

## Capabilities

### New Capabilities

- `sandbox-server-backup`: private copies of a sandbox thread's work on the funny server.

## Impact

- `packages/shared`: a `sandbox_backups` table (SQLite and PostgreSQL) and sandbox-only data operations.
- `packages/runtime`: `sandbox-backup-git.ts` separates making a copy from sending it; a second destination; the choice of destination; restore.
- `packages/server`: copy store, limits in `instance_settings`, deletion on archive, discarding a copy.
- `packages/api`: admin procedures for the limits and the space in use.
- `packages/client`: card texts and the action to continue without the copy; the setting's description; the admin's limits in Preferences.
- One migration. Needs a server deploy and `FUNNY_BUILD_COMMIT` set to a commit that has the change; it applies to new sandboxes.
