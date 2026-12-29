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

| Variable              | Value                                    |
| --------------------- | ---------------------------------------- |
| `FUNNY_CHECKOUT_REPO` | `https://github.com/ironmussa/funny.git` |
| `FUNNY_CHECKOUT_DIR`  | `/data/home/funny/funny`                 |

With them the first start clones the repository and installs its dependencies
(`scripts/bootstrap-checkout.sh`); a folder that exists is never touched. The path
is the one the funny project has on `funny-runner`, so the project needs no change
when it is pinned to this machine.

## Linking it

A new runner is linked as a **general** one. While no general runner is chosen, any of
them may get the work of any project; once one is chosen, it alone does, and the new
one gets nothing until a project is pinned to it. So, in this order:

1. **Project settings > Runner > Your general runner**: choose the current runner.
2. **Settings > Runners > Link a runner**: enter the code the service prints in its
   Railway logs (a new one every 15 minutes) and approve it.
3. **Project settings of funny > Runner**: choose the new runner as its dedicated one.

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
