# Tasks

## 1. Do not inherit

- [ ] 1.1 List the funny processes started with a scrubbed environment that read a port variable (PTY daemon, desktop runner, `dev:instance`), and give each its value explicitly
- [ ] 1.2 Add the port names to `child-env.ts`, with table tests that also cover a delivered value

## 2. Keep and deliver

- [ ] 2.1 Allocate ports when `envFiles` is empty, and write `funny-ports.json` in the worktree's git directory
- [ ] 2.2 One function that reads a worktree's ports, validating the file
- [ ] 2.3 `worktree-ports` layer in `planEnv`, below project secrets, with its row in the layer table test
- [ ] 2.4 The same variables for commands, checks and terminals of the thread
- [ ] 2.5 The system prompt names the ports

## 3. Finish

- [ ] 3.1 On an isolated instance: two worktree threads of one project start a `strictPort` server at the same time
- [ ] 3.2 Docs: `openwiki/domain/threads-and-worktrees.md`, CLAUDE.md
- [ ] 3.3 `bun run lint`, `bun run typecheck`, affected suites
