## 1. Before coding

- [ ] 1.1 Measure the free space of the production volume and settle the default limits

## 2. Shared

- [ ] 2.1 `sandbox_backups` table in both dialects, with its migration
- [ ] 2.2 The five data operations, sandbox only, with input schemas and wire format

## 3. Server

- [ ] 3.1 Copy store in the data directory: chunks, encryption, complete-then-replace
- [ ] 3.2 Limits in `instance_settings`; admin procedures to read and save them, with the space in use; audit
- [ ] 3.3 Operation handlers; check of the thread's current sandbox at begin and commit
- [ ] 3.4 Discard a copy: owner only, audited
- [ ] 3.5 Delete the copy on every way to archive or delete a thread; refuse copies of an archived one; daily pass for what is left
- [ ] 3.6 Tests: other runner, replaced sandbox, cut upload, changed chunk, each limit, limits changed while in use, archive during an upload, daily pass

## 4. Runtime

- [ ] 4.1 Separate making a copy from sending it in `sandbox-backup-git.ts`
- [ ] 4.2 Bundle against the default branch asked of the thread's repository
- [ ] 4.3 Choose the destination; no fallback between them
- [ ] 4.4 Restore the newest copy; fetch a missing base by its SHA
- [ ] 4.5 Before skipping unchanged work, check that the server still has the copy
- [ ] 4.6 Tests with real repositories: uncommitted files, several branches, rewritten default branch, copies in both places, oversized work

## 5. Client

- [ ] 5.1 Card texts that name the destination; "Continue without the copy" with its confirmation
- [ ] 5.2 New description of "Copy work to a public repository"
- [ ] 5.3 Limits and space in use in Preferences, admins only, with their entries in the settings index
- [ ] 5.4 Tests

## 6. Docs and check

- [ ] 6.1 `openwiki/operations/deployment-and-auth.md` and `CLAUDE.md`: destinations, limits, deletion on archive, one replica
- [ ] 6.2 Lint, typecheck, tests
- [ ] 6.3 In a real sandbox of a public repository, destroy the machine and recover the work, with a direct and a reverse runner link
