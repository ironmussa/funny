#!/bin/sh
# Keeps one command running beside the runner: FUNNY_COMPANION_COMMAND, any shell
# command, started in the home folder and started again when it ends, waiting
# longer each time (5 s, doubled up to 5 min). start-railway-runner.sh runs this in
# the background when the variable is set (docs/guides/railway-dev-machine.md has
# an example).
#
# SIGTERM to this script stops the command for good; ending the command alone
# restarts it.
set -u

command="${FUNNY_COMPANION_COMMAND:?}"
log="${FUNNY_DATA_DIR:?}/companion.log"
first_delay=5
max_delay=300
# A command that ran this long was healthy: the next wait is the first one again.
healthy_after=600

group=
stop() {
  trap '' TERM INT
  # The whole group: the shell of a compound command does not pass signals on.
  if [ -n "$group" ]; then
    kill -TERM "-$group" 2>/dev/null
    wait "$group"
  fi
  echo 'companion: stopped'
  exit 0
}
trap stop TERM INT

cd "$HOME" || exit 1
delay=$first_delay
while :; do
  # One log per run, and the run before it, which says why that one ended.
  if [ -f "$log" ]; then mv -f "$log" "$log.1"; fi
  echo "companion: starting (log: $log)"
  started=$(date +%s)
  # The runner's NODE_ENV=production describes the runner, not this command.
  setsid env -u NODE_ENV sh -c "$command" >"$log" 2>&1 </dev/null &
  group=$!
  wait "$group"
  code=$?
  # What it left running would hold its ports and files.
  kill -TERM "-$group" 2>/dev/null
  if [ $(($(date +%s) - started)) -ge "$healthy_after" ]; then delay=$first_delay; fi
  echo "companion: ended with code $code, starting again in ${delay}s" >&2
  # In the background, so that a signal does not wait for it.
  setsid sleep "$delay" &
  group=$!
  wait "$group"
  group=
  delay=$((delay * 2))
  if [ "$delay" -gt "$max_delay" ]; then delay=$max_delay; fi
done
