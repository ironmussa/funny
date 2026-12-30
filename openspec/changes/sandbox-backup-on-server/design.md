## Context

`pushBackup` (`runtime/services/sandbox-backup-git.ts`) makes one commit whose tree is the working tree and whose parents are HEAD, the index and every local branch, then pushes it. `sandbox-backup.ts` decides when to copy and refuses a public repository. `checkoutProjectIntoSandbox` restores after the clone and before `postCreate`.

In production the server has one replica and a 5 GB volume at `/data`, which also holds its other data. How much of it is free has not been measured.

## Decisions

### On the server's disk, not the runner's

The sandbox is what gets lost, and the user's other runner may be offline or absent. The server is there whenever a sandbox is made, and already decides which runner belongs to which thread.

### A Git bundle of what GitHub's default branch does not have

The runner makes the same commit as today and writes it with `git bundle`, leaving out what is reachable from the default branch. The tip is asked of the thread's repository with the URL the server gave, never read from `origin/*`: the agent can change those refs.

Only the default branch is a base. Leaving out other pushed branches would make smaller copies, but deleting such a branch after a merge is normal and would leave a copy without its base. If the default branch is rewritten, the restore asks GitHub for the base commit by its SHA, and fails if GitHub no longer has it.

### Over the gRPC data channel, in 1 MB chunks

Some sandboxes cannot call the server: with `runnerLink = 'reverse'` the server dials in. HTTP would not work there. The existing data channel works for both links. One chunk is in flight at a time, so a copy does not hold up the agent's events.

Operations, all `sandbox: 'only'` and `scope: 'refs'`:

| Operation                      | Does                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `data:sandbox_backup_begin`    | Declares size, digest and base; checks the limits; answers an upload id       |
| `data:sandbox_backup_chunk`    | Stores one numbered chunk                                                     |
| `data:sandbox_backup_commit`   | Checks count, size and digest; makes the copy the current one                 |
| `data:sandbox_backup_describe` | Answers the current copy's date, size, digest and base, or that there is none |
| `data:sandbox_backup_read`     | Answers one chunk                                                             |

Besides the scope rule, the server checks that the caller is the runner stored in the thread's `thread_sandboxes` row now, at begin and again at commit. A replaced machine that comes back cannot overwrite the new one's work.

### Replace only when complete

Chunks go to a new folder, `<DATA_DIR>/sandbox-backups/<copyId>/`, with a server-made id: no path comes from a runner. Commit points the thread's row at the new folder with a compare-and-set on the previous copy id and the sandbox's generation, then removes the old folder. An upload cut short changes nothing; its folder is removed after an hour.

`sandbox_backups` holds: thread, owner, repository, copy id, generation, base SHA, bytes, chunk count, digest, encrypted key, `saved_at`.

### Encrypted with a key per copy

The keyring's `encrypt` takes text, and loading a whole copy as text is wasteful. Each copy gets a random AES-256-GCM key, stored encrypted with the keyring. Each chunk is sealed on its own, with the copy id and its number as authenticated data, so chunks cannot be moved or swapped.

This protects a leaked volume or disk copy that comes without the keyring. It does not protect from whoever controls the server; by default the keyring is in the same data directory.

### Limits, set by an admin

| Limit                      | Default |
| -------------------------- | ------- |
| One copy                   | 100 MB  |
| One user                   | 500 MB  |
| All copies                 | 2 GB    |
| Free disk that must remain | 1 GB    |

They are kept in `instance_settings` and changed in Preferences by an admin only (`adminProcedure`): the disk belongs to the whole installation, so a member or a project cannot raise its own share. The same place shows the space copies use and the free disk, and has a switch that turns server copies off. There are no environment variables for them: one source of truth.

The server refuses values where one copy's limit is above one user's, or one user's above the total. A change is audited and applies to the next copy, without a restart. Lowering a limit, or turning copies off, deletes nothing: existing copies can still be restored, and only new ones are refused.

Uploads under way count, at their declared size. A copy over a limit is refused before any chunk is sent. Copies of threads in use are never deleted to make room: that would lose one user's work for another's. The defaults must be checked against the production volume before release.

### Which destination

| Repository                                         | Destination    |
| -------------------------------------------------- | -------------- |
| Private                                            | GitHub, as now |
| Public, project allows public copies               | GitHub, as now |
| Public otherwise, or its visibility cannot be read | Server         |

A failure on one destination is shown, not retried on the other: falling back from the server to GitHub could publish work.

A repository can change visibility, so a thread may have a copy in both places. A restore asks both and takes the newest. If either cannot answer, the setup fails rather than restore an older copy silently.

### A copy that cannot be restored

The rule stays: an agent never starts over a copy that exists. A server copy can be lost for good, though (a replaced volume, a lost key), and the thread must not be stuck. The failure card offers its owner "Continue without the copy", with a confirmation. It discards the server's row, is audited, and is never available to an agent or a sharee.

### Deleted with the archive

Archiving or deleting a thread deletes its server copy at once, whichever way it was archived (its menu, the board, a branch cleanup). There is no grace period: archiving is how the user says the work is finished, and the space is limited.

- **An upload under way:** the server refuses begin and commit for an archived thread, and commit checks it in the same transaction that makes the copy current, so a late copy cannot bring one back. The runner takes this refusal as "nothing to copy" and shows no card.
- **Unarchiving:** archiving does not destroy the sandbox. If the machine still exists, the next turn copies again. The runner remembers the last copy's fingerprint and would skip unchanged work, so before skipping it asks the server whether that copy is still there. If the machine is gone, the new one starts from the repository and the thread says there was no copy.

A daily pass deletes what a failure left behind: copies of archived or missing threads, uploads cut short, and folders no row names, once they are an hour old. It reads its own table, not the activity list, which the user can clear.

Copies on GitHub keep their present rule, 30 days after the thread is deleted.

## Alternatives

- **Bucket:** no shared disk, and works with several replicas, but every installation must configure one. The store is a small interface (write, read, delete), so it can be added.
- **A private companion repository:** each user must create it and install the GitHub App there, and the first copy sends the whole history.
- **An encrypted copy in the public repository:** a leaked key would expose everything anyone fetched before.
- **A disk snapshot of the machine:** differs by provider, and holds credentials.

## Risks

- **Archived by mistake:** the copy is gone at once. The work is still in the sandbox while its machine exists, but if that is lost too, what was not pushed cannot be recovered.
- **The volume is lost:** the copies go with it. Work in live sandboxes is not affected, and the next copy is made again.
- **Several server replicas:** the disk is not shared, so this needs one replica or a shared data directory. Document it.
- **Large branches:** work far from the default branch may pass 100 MB. The card says so and asks to commit and push.
- **More data on the server:** it now holds unfinished code of public projects. It is encrypted, and served only to the thread's own sandbox.
