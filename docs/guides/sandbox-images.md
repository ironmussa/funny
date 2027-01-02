# Sandbox images

funny keeps two kinds of machine image in a sandbox provider's account. They look alike in the provider's list, but they have different contents, owners and lifetimes.

|                     | Runner image (agents)                                       | Test image                                                    |
| ------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| **For**             | Threads and factory runs in a sandbox                       | Running this repository's tests off your computer             |
| **Name (InstaBox)** | `funny-runner-<commit>`, `funny-runner-<variant>-<commit>`  | `funny-tests-<base>-<id>`                                     |
| **Made by**         | The server, by itself                                       | `scripts/remote-test.ts`, by itself                           |
| **Code in it**      | funny at the server's commit, cloned from GitHub            | funny as it is in your checkout, uncommitted changes included |
| **Providers**       | Those that can build templates (InstaBox, Railway)          | InstaBox only                                                 |
| **Credential**      | The sandbox connection saved in Preferences                 | The project secret `INSTABOX_API_KEY`                         |
| **Old ones**        | Its own are deleted by the server when a new one is ready   | Deleted by the script when a new one is ready                 |
| **Source**          | `packages/sandbox/`, `server/src/services/thread-sandboxes` | `scripts/remote-test.ts`, `scripts/lib/instabox.ts`           |

An image is a saved disk ("snapshot" in InstaBox, "checkpoint" in Railway, "template" in funny's code). It is stored **in the provider's account that owns the credential**, never in this repository, in GitHub or on your computer. On InstaBox, see them in the dashboard under **Snapshots**. A machine started from an image is a copy: what it does never changes the image.

## Runner image

What a sandbox thread's machine starts from, so the thread waits seconds instead of the minutes an installation takes.

**How it is made** (`template-manager.ts`, `buildTemplate` of each provider):

1. The server starts a temporary machine.
2. The machine runs the install script (`runnerCommandsFor(variant)`): it clones funny at the server's commit, installs the dependencies, the GitHub CLI and the search tools, and builds the native module.
3. On InstaBox the machine is stopped and its disk is saved.
4. The temporary machine is deleted. The server records the image as its own (`sandbox_templates`) and deletes the ones it had made for other commits.

**When it is made:** in the background, for each connection and variant that a project uses (`template-prewarm.ts`). A thread that finds no image installs the runner on its own machine, and the image is built for the next one.

**What is not in it:** the project, and any credential. The project is cloned, and the runner gets its server address and its single-use token, when a thread's machine starts.

**Which commit:** `FUNNY_BUILD_COMMIT`, else Railway's own commit variable, else the commit of the local checkout. It must be pushed to GitHub, because the machine clones it from there. A new server commit therefore needs a new image, which the server builds by itself.

**Several servers on one account:** each server deletes only the images in its own record, so two servers on different commits do not touch each other's. Three cases to know:

- Servers on the same commit share one image. When the server that made it moves to another commit, it deletes that image, and the other server makes its own.
- An image that no server recorded is never deleted: one from before the record existed (2026-12-31), or from a server that is gone. Delete it in the provider's dashboard.
- Removing a connection in Preferences forgets its images, since they cannot be deleted without its credential.

The variants (`base`, `desktop`, `android`, `windows`) are described in [Sandbox variants](../../openwiki/operations/deployment-and-auth.md#sandbox-variants).

## Test image

What `scripts/remote-test.ts` starts its machines from. Each run gets a machine of its own, sends it the files that differ from the image, runs the tests and deletes the machine.

```bash
bun scripts/remote-test.ts                 # run the client's suite
bun scripts/remote-test.ts -- <command>    # run another command
bun scripts/remote-test.ts image           # make the image now
```

### What uses it by itself

`scripts/run-tests.ts` sends the heavy suites (`HEAVY_SUITES` in `scripts/remote-suites.ts`: client, core, runtime, server and shared) to InstaBox when they run whole, each on a machine of its own and all at once. This covers `bun run test`, its `--scope packages/<name>` and the pre-push hook. The hook sends the pushed commit, not what is uncommitted.

These stay on your computer:

- Single test files, and the suites that take seconds.
- Everything, when there is no key or `FUNNY_TEST_REMOTE=off` is set.
- A suite that InstaBox could not run to its end (`remote-test.ts` exits with 75: no network, a bad key, the 10-minute limit). The run says so and starts it here.

The progress widget in the thread shows the steps of each machine (create it, send the files, run the tests, delete it) and how long each takes. While the files are sent, the machine reads its own disk ahead: a new machine gets each file of its image from InstaBox's storage the first time it is read, and a test that starts a whole server could pass its time limit waiting for that.

The suites that run here still take turns, one test run at a time on the whole computer.

**The key:** the project secret `INSTABOX_API_KEY` (**Project settings > Secrets**), stored encrypted on the server. Who gets it:

- **Agents** have it in their environment, so a `git push` they run sends the suites away.
- **`funny_run_checks`** gets it because `.funny.json` names it (`checks.test.secrets`).
- **Your own terminal, `funny_run_command` and a push from funny's interface** get no project secret, so their suites run on your computer. In a terminal, export `INSTABOX_API_KEY` to change that.

It is a separate entry from the sandbox connection of Preferences, whose credential never leaves the server. Both can hold the same key.

### The image

**How it is made:** a temporary machine of 8 vCPU and 16 GB gets the files of your checkout, installs Bun, Rust and the dependencies, and builds the native module. It is then stopped, saved and deleted. It takes 2 to 3 minutes (measured 2026-12-31).

**What is not in it:** files git ignores (`.env` among them), untracked files named like credentials, and the InstaBox key.

**When it is made:** by itself. The first run makes it and waits for it. After that, a run that finds it more than 7 days old uses it as it is and starts making a new one in the background, on InstaBox. The old one is deleted once the new one is ready. If nobody runs tests, nothing is renewed.

It does not have to match your checkout. Each run brings its own machine up to date:

| What changed since the image   | What the run does                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| Source files                   | Sends the ones that differ                                                                 |
| `bun.lock` or a `package.json` | Also runs `bun install` (a few seconds)                                                    |
| `packages/native-git` (Rust)   | Also builds it (about 20 s), except for the client and server suites, which do not need it |

**Branches with another base:** the image's name holds a hash of its base (the Bun version and the system tools, `IMAGE_SETUP` in the script). A branch that changes the base gets an image of its own, and does not delete the others'. One that nobody renewed for 14 days is deleted by the next image that is made.

The server never touches these images: it only deletes the `funny-runner-*` ones it recorded.
