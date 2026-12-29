# Developing funny on Railway (`funny-dev`)

`funny-dev` is a second runner of the production funny, on its own Railway service
and volume. Agents edit funny there, and the same machine runs the edited code as
an isolated instance, so a change shows in the browser without a build, a deploy
or CI.

- **The runner** is a deployed build. It does not run the code being edited, so a
  bad change does not take the tool away.
- **The instance** (`bun run dev:instance`) has its own server, runner, SQLite
  database and ports. It is not connected to production.

The service and its volume are declared in `.railway/railway.ts`. Its domain,
made with `railway domain --service funny-dev --port 5180`, targets the client
port of the first instance, never the runner.

## Variables

The ones of `funny-runner`, without `RUNNER_HOST` and `RUNNER_PUBLIC_MEDIA_URL`
(the runner listens on loopback only), plus:

| Variable                  | Value                                                |
| ------------------------- | ---------------------------------------------------- |
| `FUNNY_CHECKOUT_REPO`     | `https://github.com/ironmussa/funny.git`             |
| `FUNNY_CHECKOUT_DIR`      | `/data/home/funny/funny`                             |
| `FUNNY_COMPANION_COMMAND` | Optional, see [below](#starting-it-with-the-machine) |

With the first two, the first start clones the repository and installs its
dependencies (`scripts/bootstrap-checkout.sh`); a folder that exists is never touched. The path
is the one the funny project has on `funny-runner`, so the project needs no change
when it is set to run on this machine.

## Linking it

Each project runs on one runner, and a runner linked beside another gets no work until
a project is set to it:

1. **Settings > Runners > Link a runner**: enter the code the service prints in its
   Railway logs (a new one every 15 minutes) and approve it.
2. **Project settings of funny > Runner > Runner for this project**: choose the new
   runner. The other projects stay where they are.

Your **default runner** (same page) is the one new projects get and scratch threads run
on: the first runner you linked, until you choose another.

## Using it

Ask an agent of the funny project to start, with `funny_run_command` and
`service: true`:

```bash
bun run dev:instance --name dev --public-url https://funny-dev-production.up.railway.app
```

The clone has no `.env`: the instance makes its own runner secret, and its runner
links itself to the instance's `admin`, so there is no code to approve in it. That
runner is not the one linked to production.

The domain reaches it only on client port 5180, so run one public instance at a
time. The password of `admin` is in `~/.funny-dev/dev/admin-password.txt`. Whoever
signs in runs commands on the machine, and Vite serves the checkout's files without
a sign-in: stop the instance when you are done.

## Starting it with the machine

A runner service with `FUNNY_COMPANION_COMMAND` keeps that shell command running
beside the runner, from each start of the container (`scripts/run-companion.sh`).
It works on any runner and knows nothing about the command. The runner does not
wait for it. When the command ends, it is started again after 5 seconds, then after
twice as long each time, up to 5 minutes.

On `funny-dev` the command is the instance:

```bash
cd /data/home/funny/funny && bun run dev:instance --name dev --public-url https://funny-dev-production.up.railway.app
```

**The URL is then open all the time**, with the exposure described above: change
the generated `admin` password, and put access control in front of the domain or
leave the variable out.

The instance runs what is checked out in that folder, not an agent's worktree, and
nothing updates that checkout: pull there, run `bun install` when the dependencies
changed, and restart the instance.

On the machine (a terminal or an agent of the funny project):

```bash
# Read its output (companion.log.1 is the run before)
tail -f /data/companion.log

# Restart it
pkill -f '[s]cripts/dev-instance.ts --name dev '

# Stop it until the container starts again
pkill -f '[r]un-companion.sh'
```

Keep the brackets: without them `pkill` also matches the shell that runs it. To
turn it off for good, delete the variable, which redeploys the service. Do not
start `--name dev` by hand while it runs: its ports are taken. Once stopped, the
command of the section above works as before.
