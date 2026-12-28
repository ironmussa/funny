# Automations in the repository (`.funny/automations/`)

An automation is a prompt that runs on a schedule. One you make in funny is yours. One the repository defines is a file on the **default branch**: the team reviews it in a pull request, and any member can run it.

A file runs nothing by itself. It runs while **one member has it on**, with that member's account: on that member's machine, in a worktree of its own, or in a sandbox of theirs.

## Example

`.funny/automations/dead-code.yaml`:

```yaml
id: dead-code
name: Dead code
schedule: '0 3 * * *' # Every night at 03:00, five-field cron
prompt: |
  Each finding is an export or a file nothing uses.
  Check that it is really unused: look for dynamic imports and for uses in configuration.
  Propose one issue per area, and dismiss the ones that are used.
check:
  command: bunx knip --reporter compact
  findings_exit_codes: [0, 1]
  timeout_minutes: 10
issues:
  mode: grouped
  label: maintenance
  max_open: 3
```

| Field                         | What it is                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `id`                          | Who the automation is, for good. Lower-case letters, digits and dashes, up to 64.                         |
| `name`, `schedule`            | As in funny.                                                                                              |
| `prompt` or `prompt_file`     | One of them. `prompt_file` is a path under `.funny/`.                                                     |
| `skill`                       | The folder of a skill in the repository, which the agent follows.                                         |
| `check`                       | A command that runs first. The agent starts only when it prints a finding (a line) that is new.           |
| `issues`                      | Turns findings into issues. Needs a `check`. `mode` is `grouped` (sub-issues of one issue) or `separate`. |
| `runs_in`                     | Where each run works: `worktree` (the default) or `sandbox`. See below.                                   |
| `provider`, `model`, `effort` | The agent. Without them, funny's defaults. With a check or a skill, the provider is `claude` or `codex`.  |

Without `issues`, the agent's report stays in the thread of the run, which only the member who has the automation on can read. Leave `issues` out when a finding must not be public, as a security problem in a public repository.

An unknown field is refused, so a typo is not silently ignored. A folder holds at most 50 files of 32 KB.

## Where a run works

Each run gets a new worktree of the remote's default branch, fetched at that moment. The project's setup commands run in it, then the check, then the agent, all on the same commit. Your own checkout is neither read nor changed.

The worktree and its branch are removed when the run ends. If the agent never started (the check found nothing new, or failed), the run's thread is deleted too, and the run stays in the history. If it did, the thread stays and you can read it; to go on working there, use the notice it shows to continue in a new worktree.

If the branch cannot be fetched or the setup fails, the run fails and says why. It never falls back to your checkout.

**Try the check** runs once on your machine in a temporary worktree, and stores nothing. This is so with `runs_in: sandbox` too.

### In a sandbox

With `runs_in: sandbox`, each run starts a new machine instead, and everything else is the same:

```yaml
id: old-dependencies
name: Old dependencies
schedule: '0 4 * * 1'
prompt: Say which of these updates are safe, and why.
runs_in: sandbox
check:
  command: bun scripts/outdated.ts
```

- The machine is the one of **your sandbox settings for the project** (Project settings). The file cannot choose its size or its account. Without them, or with a Windows machine, turning it on is refused; if they go away later, its runs fail and say so. A run never moves to a worktree instead.
- **You pay for the machine on every run**, also when the check finds nothing new. It is destroyed when the run ends. If you write in the run's thread later, a new one is opened.
- It runs with your own computer turned off.
- Only Claude runs in a sandbox. The agent is always read-only there, without network, also with no check.
- Runs wait behind people and work in progress when no machine is free, so the time of a run is not exact. One that waits past its check's time limit fails.

What it isolates: the check and the project's setup run on a machine that has none of your files. They are not without any access: they can read the token the machine uses for this repository, and they have network.

Leave a check in a worktree when it needs something of your machine: a local service, a tool you installed by hand, a login, or files outside the repository.

## Turning one on

**Project settings > Automations > In the repository** lists them, with who has each one on. You need to be able to start threads in the project.

- Only one member has it on at a time, so a check does not run twice. Another can take it over after it is turned off, by that member or by someone who manages the project.
- A new owner keeps the known findings and issues: nothing is opened again.
- If the owner loses access to the project, it is turned off.
- To change it, change the file. **Make a copy in funny** gives you an independent one to edit.

## What you approve

Turning on an automation with a check approves its **command line, exit codes and time limit**, and **where it runs**. If a merge changes any of them, it stops running until its owner approves the new one, shown beside the old one. Changes to the other fields apply at once and appear in **Activity**.

> **Important:** you approve the command line, not what it runs. A command like `bun scripts/check.ts`, and the project's setup commands, run code of the default branch with your user, on your machine (or in your sandbox, which you pay for). That code can change without asking you again. It is the same trust you give the branch when you install its dependencies.

A finding is known by its line, or by the `id` of a line that is a JSON object. Print the same line for the same problem: a count, a date or a line number in it makes an old problem look new. With an `id`, the rest of the object can carry what the agent needs to know, since it has no network. A command that cannot look must exit with a code that is not in `findings_exit_codes`: with an accepted code, printing nothing means that every problem is gone.

The command gets no credential of funny or of the project in its environment, but it can read what your user can read. The agent itself runs read-only.

## When a change is seen

funny reads the default branch every 15 minutes, for projects in use. **Check now** reads it at once.

- What identifies an automation is its `id`: rename the file and it keeps its owner, findings and history.
- What tells versions apart is git's own id of each part: the file, the `prompt_file` and the whole `skill` folder. A skill that changes is noticed although the automation's file did not. There is no version number to raise.
- A run uses the version funny read last, not what is in your checkout.
- A file that stops being valid shows its error, and the last valid version stays in use. Two files with one `id` are both errors.
- When a file is removed, its automation is turned off. Its owner can delete it with its history.

### Skills

The agent gets the text of `SKILL.md` and of the `.md` files beside it: at most 4 files of 200,000 characters. Its scripts are not run; put what has to be executed in the `check`. The folder has to be tracked by git: many repositories ignore `.claude/` and `.agents/`, and a skill there is not found.

## Saving one you made

**Save to the repository**, on the automation's row, opens a pull request with its file. It goes on running as it is. When the pull request is merged, the same automation follows the file, with its history and findings. If the merged check is another one, it waits for your approval. Close the pull request, and nothing changes.

## Needs

- The deployment's [GitHub App](../../INSTALL.md) installed on the repository, and the project's owner with access to it: the files are read with their access, whoever asks.
- The project's owner has connected their runner once: which repository is read comes from their checkout, never from another member's.
