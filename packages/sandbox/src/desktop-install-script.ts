/**
 * The virtual display of a `desktop` sandbox (openspec sandbox-desktop-variants,
 * D2): packages, a session script and its service. It runs as a command of its
 * own before the runner's installer, since a provider caps how long one command
 * may take. Unlike the optional tools of a base machine a failure here is
 * fatal: a desktop sandbox without a desktop is the wrong machine.
 *
 * The display and the session bus have fixed addresses, in `DESKTOP_ENV_FILE`:
 * the runner reads them however it is started, and every program its agent
 * opens inherits them. Accessibility is switched on before the display counts
 * as ready, because Chromium (Electron) reads that switch when it starts and
 * otherwise never lists its windows to `agent-desktop`.
 */

const DESKTOP_DIR = '/opt/funny-desktop';
const DESKTOP_SERVICE = 'funny-desktop.service';
/** `up` starts the display and waits for it; present only on a desktop machine. */
export const DESKTOP_SESSION = `${DESKTOP_DIR}/session`;
/** `DISPLAY` and the session bus, for the runner and what it starts. */
export const DESKTOP_ENV_FILE = `${DESKTOP_DIR}/env`;

export const DESKTOP_INSTALL_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail
RUN_USER="\${FUNNY_RUN_USER:-$(id -un)}"
RUN_HOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"

if ! command -v apt-get >/dev/null 2>&1; then
  echo "a desktop sandbox needs a machine with apt" >&2
  exit 1
fi
# A base image whose user is root may ship without sudo, which every step below uses.
if ! command -v sudo >/dev/null 2>&1 && [ "$(id -u)" = "0" ]; then
  apt-get update -qq && apt-get install -y -qq sudo
fi

sudo apt-get update -qq >/tmp/funny-desktop-install.log 2>&1 || true
# Ubuntu 24.04 renamed it; the old name has no candidate there.
ASOUND=libasound2
if apt-cache show libasound2t64 >/dev/null 2>&1; then ASOUND=libasound2t64; fi
# The display, accessibility, funny's screen capture, and what Electron apps link against.
if ! sudo env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y -qq --no-install-recommends \\
  xvfb openbox x11-utils dbus dbus-x11 at-spi2-core libglib2.0-bin \\
  python3 python3-gi gir1.2-gstreamer-1.0 gir1.2-gst-plugins-base-1.0 gstreamer1.0-x \\
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-ugly \\
  gir1.2-gtk-3.0 libnss3 libgbm1 libxss1 libsecret-1-0 "$ASOUND" \\
  fonts-dejavu-core fonts-liberation adwaita-icon-theme >>/tmp/funny-desktop-install.log 2>&1; then
  echo "the display packages did not install:" >&2
  tail -n 5 /tmp/funny-desktop-install.log >&2
  exit 1
fi

sudo mkdir -p ${DESKTOP_DIR}
sudo tee ${DESKTOP_ENV_FILE} >/dev/null <<ENVFILE
DISPLAY=:99
XDG_SESSION_TYPE=x11
DBUS_SESSION_BUS_ADDRESS=unix:path=$RUN_HOME/.funny-desktop-bus
ENVFILE
sudo tee ${DESKTOP_SESSION} >/dev/null <<SESSION
#!/usr/bin/env bash
RUN_USER="$RUN_USER"
export HOME="$RUN_HOME"
SESSION
sudo tee -a ${DESKTOP_SESSION} >/dev/null <<'SESSION'
# up:   start the display and wait until it is ready (as root).
# run:  the display in the foreground, until one of its parts ends.
# wait: until it is ready, or say why not.
set -u
set -a; . ${DESKTOP_ENV_FILE}; set +a
status() {
  timeout 5 gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \\
    --method "org.freedesktop.DBus.Properties.$1" org.a11y.Status "\${@:2}"
}
switched_on() { status Get "$1" | grep -q true; }
ready() { xdpyinfo && switched_on IsEnabled && switched_on ScreenReaderEnabled; }
soon() {
  local end=$((SECONDS + 30))
  until "$@" >/dev/null 2>&1; do [ "$SECONDS" -lt "$end" ] || return 1; sleep 0.2; done
}
run() {
  # Left behind when the machine was stopped or saved with the display on.
  rm -f "/tmp/.X\${DISPLAY#:}-lock" "/tmp/.X11-unix/X\${DISPLAY#:}" "\${DBUS_SESSION_BUS_ADDRESS#unix:path=}"
  trap 'kill $(jobs -p) 2>/dev/null' EXIT
  trap 'exit 0' TERM INT
  Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp &
  local display=$!
  dbus-daemon --session --nofork --nopidfile --address="$DBUS_SESSION_BUS_ADDRESS" &
  local bus=$!
  soon xdpyinfo || return 1
  soon status Set IsEnabled '<true>' || return 1
  soon status Set ScreenReaderEnabled '<true>' || return 1
  openbox &
  wait -n "$display" "$bus"
}
as_user() { if [ "$(id -un)" = "$RUN_USER" ]; then "$@"; else runuser -u "$RUN_USER" -- "$@"; fi; }
case "\${1:-}" in
  run) run ;;
  wait) soon ready || { echo "The virtual display of this sandbox did not start" >&2; exit 1; } ;;
  loop) while :; do as_user "$0" run; sleep 2; done ;;
  up)
    if [ -d /run/systemd/system ]; then
      systemctl start ${DESKTOP_SERVICE}
    else
      # The lock keeps a second call from starting another one.
      setsid flock -n /run/funny-desktop.lock "$0" loop </dev/null >>/var/log/funny-desktop.log 2>&1 &
    fi
    as_user "$0" wait ;;
  *) echo "usage: $0 up|run|wait" >&2; exit 2 ;;
esac
SESSION
sudo chmod 755 ${DESKTOP_SESSION}

if [ -d /run/systemd/system ]; then
sudo tee /etc/systemd/system/${DESKTOP_SERVICE} >/dev/null <<UNIT
[Unit]
Description=virtual display of the funny sandbox

[Service]
User=$RUN_USER
ExecStart=${DESKTOP_SESSION} run
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
UNIT
# The runner starts after the display, with its addresses, and not without it.
sudo mkdir -p /etc/systemd/system/funny-runner.service.d
sudo tee /etc/systemd/system/funny-runner.service.d/desktop.conf >/dev/null <<UNIT
[Unit]
Wants=${DESKTOP_SERVICE}
After=${DESKTOP_SERVICE}

[Service]
EnvironmentFile=${DESKTOP_ENV_FILE}
ExecStartPre=${DESKTOP_SESSION} wait
UNIT
sudo systemctl daemon-reload
sudo systemctl enable ${DESKTOP_SERVICE} >/dev/null 2>&1
fi
sudo ${DESKTOP_SESSION} up
echo "funny desktop installed"
`;
