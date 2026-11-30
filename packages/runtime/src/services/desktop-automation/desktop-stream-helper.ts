/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The capture helper behind the live desktop stream (desktop-stream.ts): a
 * Python + GStreamer program the runner writes to a file and runs. Kept here
 * as a string, so the runtime build carries it without bundling a .py asset.
 *
 * Linux only. On Wayland it asks the ScreenCast portal for the screen, or with
 * `--source window` for one window (GNOME shows its dialog, where the user
 * picks the window, the first time; the portal's restore token, kept in
 * `--token-file`, makes later starts skip it while that window is open) and
 * reads the PipeWire stream. On X11 it reads the display with `ximagesrc`, or
 * with `--source window` the window the user clicks (`xwininfo`, from
 * x11-utils, waits for that click). Each frame is scaled to `--width` and
 * limited to `--fps`; a window keeps the size it had when the stream started
 * (a resized window is scaled into it, with borders).
 *
 * GNOME sends a window as a buffer the size of the monitor with the window
 * inside it, and GStreamer 1.24's pipewiresrc keeps no crop metadata; the
 * buffer's fourth channel is alpha (the window opaque, its shadow translucent,
 * the rest transparent). So the helper measures the window's opaque box on
 * the first frame, and every 2 s after, and cuts it out with `videocrop`.
 *
 * Video (`--codec h264`, or `auto` when GStreamer has `x264enc`): H.264
 * constrained baseline, Annex B, one access unit per frame, no B-frames, a
 * keyframe every `--keyframe-seconds` so a browser that joins late or lost a
 * frame recovers without asking. Without an encoder (or with `--codec jpeg`)
 * each frame is a JPEG, at `--jpeg-width` / `--jpeg-fps`.
 *
 * Protocol: stdout carries frames, each a 16-byte header (big-endian u32
 * payload length, u32 width, u32 height, u32 kind: 0 JPEG, 1 H.264 keyframe,
 * 2 H.264 delta frame) then the payload. stderr carries one JSON object
 * per line: `{"state": "consent" | "live" | "stopped", "reason"?}`. The helper
 * stops on SIGTERM or when its stdin closes (the runner went away).
 *
 * Needs python3 with PyGObject (gi), GStreamer 1.x with `pipewiresrc` (Wayland)
 * or `ximagesrc` (X11), `jpegenc` and `videoscale`: installed with GNOME.
 * `x264enc` (gstreamer1.0-plugins-ugly) is optional.
 */

export const DESKTOP_STREAM_HELPER_VERSION = 4;

export const DESKTOP_STREAM_HELPER_SOURCE = String.raw`#!/usr/bin/env python3
import argparse, json, os, re, signal, struct, subprocess, sys, time

def status(state, reason=None):
    entry = {"state": state}
    if reason:
        entry["reason"] = str(reason)[:300]
    sys.stderr.write(json.dumps(entry) + "\n")
    sys.stderr.flush()

try:
    import gi
    gi.require_version("Gst", "1.0")
    gi.require_version("GstApp", "1.0")
    from gi.repository import Gio, GLib, Gst, GstApp  # noqa: F401
except Exception as error:  # noqa: BLE001
    status("stopped", "python3-gi or GStreamer is missing: %s" % error)
    sys.exit(3)

parser = argparse.ArgumentParser()
parser.add_argument("--backend", choices=["portal", "x11"], required=True)
parser.add_argument("--token-file", required=True)
parser.add_argument("--source", choices=["screen", "window"], default="screen")
parser.add_argument("--codec", choices=["auto", "h264", "jpeg"], default="auto")
parser.add_argument("--fps", type=int, default=15)
parser.add_argument("--width", type=int, default=1280)
parser.add_argument("--max-kbps", type=int, default=2500)
parser.add_argument("--keyframe-seconds", type=int, default=2)
parser.add_argument("--jpeg-fps", type=int, default=8)
parser.add_argument("--jpeg-width", type=int, default=960)
parser.add_argument("--quality", type=int, default=50)
args = parser.parse_args()

Gst.init(None)
KIND_JPEG, KIND_KEY, KIND_DELTA = 0, 1, 2
video = args.codec != "jpeg" and Gst.ElementFactory.find("x264enc") is not None
if args.codec == "h264" and not video:
    status("stopped", "GStreamer has no H.264 encoder (x264enc)")
    sys.exit(4)
loop = GLib.MainLoop()
out = sys.stdout.buffer
state = {"pipeline": None, "session": None, "stopping": False}

def stop(reason=None):
    if state["stopping"]:
        return
    state["stopping"] = True
    pipeline = state["pipeline"]
    if pipeline is not None:
        pipeline.set_state(Gst.State.NULL)
    session = state["session"]
    if session is not None:
        try:
            bus.call_sync("org.freedesktop.portal.Desktop", session,
                          "org.freedesktop.portal.Session", "Close", None, None,
                          Gio.DBusCallFlags.NONE, 2000, None)
        except Exception:  # noqa: BLE001
            pass
    status("stopped", reason)
    loop.quit()

def on_sample(sink):
    sample = sink.emit("pull-sample")
    if sample is None:
        return Gst.FlowReturn.OK
    structure = sample.get_caps().get_structure(0)
    width = structure.get_value("width") or 0
    height = structure.get_value("height") or 0
    buf = sample.get_buffer()
    if not video:
        kind = KIND_JPEG
    elif buf.has_flags(Gst.BufferFlags.DELTA_UNIT):
        kind = KIND_DELTA
    else:
        kind = KIND_KEY
    ok, info = buf.map(Gst.MapFlags.READ)
    if not ok:
        return Gst.FlowReturn.OK
    try:
        out.write(struct.pack(">IIII", info.size, width, height, kind))
        out.write(info.data)
        out.flush()
    except (BrokenPipeError, OSError):
        GLib.idle_add(lambda: (stop("the runner stopped reading"), False)[1])
        return Gst.FlowReturn.EOS
    finally:
        buf.unmap(info)
    return Gst.FlowReturn.OK

def scaled_caps(max_width, screen):
    # 4:2:0 video needs even sides. With the screen's size known, both sides are
    # set (never upscaled); without it the width alone, and the height follows.
    if not screen or screen[0] <= 0 or screen[1] <= 0:
        return "video/x-raw,width=%d,pixel-aspect-ratio=1/1" % (max_width & ~1)
    width = min(max_width, screen[0]) & ~1
    height = max(2, int(round(width * screen[1] / float(screen[0]))) & ~1)
    return "video/x-raw,width=%d,height=%d" % (width, height)

# Where a raw frame's alpha byte is, by format: last (BGRx, ...) or first (xRGB, ...).
ALPHA_LAST = ("BGRx", "RGBx", "BGRA", "RGBA")
ALPHA_FIRST = ("xRGB", "xBGR", "ARGB", "ABGR")
WINDOW_MEASURE_SECONDS = 2.0

def opaque_box(data, width, height, offset):
    # The box (left, top, right, bottom) of the fully opaque pixels, every second row.
    if width <= 0 or height <= 0:
        return None
    stride = len(data) // height
    if stride < width * 4:
        return None
    top = bottom = None
    left, right = width, -1
    for y in range(0, height, 2):
        start = y * stride + offset
        row = data[start:y * stride + width * 4:4]
        first = row.find(b"\xff")
        if first < 0:
            continue
        if top is None:
            top = y
        bottom = y
        left = min(left, first)
        right = max(right, row.rfind(b"\xff"))
    if top is None or right - left < 16 or bottom - top < 16:
        return None
    return (left, top, right + 1, min(height, bottom + 2))

def follow_window(pipeline, max_width):
    # Crop each frame to the window's opaque box; the output size is the box of
    # the first frame (that frame is dropped, so none goes out at the monitor's size).
    crop = pipeline.get_by_name("crop")
    size = pipeline.get_by_name("size")
    seen = {"at": 0.0, "box": None, "sized": False}

    def probe(pad, info):
        now = time.monotonic()
        if seen["sized"] and now - seen["at"] < WINDOW_MEASURE_SECONDS:
            return Gst.PadProbeReturn.OK
        seen["at"] = now
        caps = pad.get_current_caps()
        if caps is None:
            return Gst.PadProbeReturn.OK
        structure = caps.get_structure(0)
        fmt = structure.get_value("format")
        offset = 3 if fmt in ALPHA_LAST else 0 if fmt in ALPHA_FIRST else None
        width = structure.get_value("width") or 0
        height = structure.get_value("height") or 0
        box = None
        if offset is not None:
            buf = info.get_buffer()
            ok, mapped = buf.map(Gst.MapFlags.READ)
            if ok:
                try:
                    box = opaque_box(bytes(mapped.data), width, height, offset)
                finally:
                    buf.unmap(mapped)
        if box and box != seen["box"]:
            seen["box"] = box
            crop.set_property("left", box[0])
            crop.set_property("top", box[1])
            crop.set_property("right", width - box[2])
            crop.set_property("bottom", height - box[3])
        if seen["sized"]:
            return Gst.PadProbeReturn.OK
        seen["sized"] = True
        if not box:
            return Gst.PadProbeReturn.OK
        size.set_property("caps", Gst.Caps.from_string(
            scaled_caps(max_width, (box[2] - box[0], box[3] - box[1]))))
        return Gst.PadProbeReturn.DROP

    pipeline.get_by_name("src").get_static_pad("src").add_probe(Gst.PadProbeType.BUFFER, probe)

def run_pipeline(source, screen=None, window=False):
    # A portal window is cut out of its monitor-sized buffer (follow_window).
    max_width = args.width if video else args.jpeg_width
    head = source + (" ! videocrop name=crop" if window else "") + \
        " ! videoconvert ! videoscale add-borders=true ! capsfilter name=size caps=\"%s\"" % \
        scaled_caps(max_width, screen)
    if video:
        # Constant quality under a bitrate ceiling: a still screen costs almost
        # nothing, a moving one stays under --max-kbps. No frame may be dropped
        # after the encoder, so the sink does not drop.
        desc = (
            head + " ! videorate drop-only=true ! video/x-raw,framerate=%d/1 ! videoconvert ! "
            "video/x-raw,format=I420 ! "
            "x264enc tune=zerolatency speed-preset=veryfast pass=qual quantizer=24 "
            "bframes=0 key-int-max=%d byte-stream=true aud=false "
            "option-string=vbv-maxrate=%d:vbv-bufsize=%d ! "
            "video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au ! "
            "appsink name=sink emit-signals=true max-buffers=30 drop=false sync=false"
        ) % (args.fps, max(1, args.fps * args.keyframe_seconds), args.max_kbps, args.max_kbps)
    else:
        desc = (
            head + " ! videorate drop-only=true ! "
            "video/x-raw,framerate=%d/1 ! jpegenc quality=%d ! "
            "appsink name=sink emit-signals=true max-buffers=1 drop=true sync=false"
        ) % (args.jpeg_fps, args.quality)
    try:
        pipeline = Gst.parse_launch(desc)
    except Exception as error:  # noqa: BLE001
        return stop("GStreamer could not build the capture: %s" % error)
    state["pipeline"] = pipeline
    pipeline.get_by_name("sink").connect("new-sample", on_sample)
    if window:
        follow_window(pipeline, max_width)
    gbus = pipeline.get_bus()
    gbus.add_signal_watch()

    def on_message(_bus, message):
        if message.type == Gst.MessageType.ERROR:
            error, _debug = message.parse_error()
            stop("capture failed: %s" % error)
        elif message.type == Gst.MessageType.EOS:
            stop("the window was closed" if args.source == "window" else "the screen stream ended")

    gbus.connect("message", on_message)
    pipeline.set_state(Gst.State.PLAYING)
    status("live")

# ── Wayland: the ScreenCast portal ──────────────────────────
bus = None
counter = [0]
SIGNATURES = {"CreateSession": "(a{sv})", "SelectSources": "(oa{sv})", "Start": "(osa{sv})"}

def portal_call(method, call_args, on_response):
    counter[0] += 1
    token = "funny_stream_%d_%d" % (os.getpid(), counter[0])
    sender = bus.get_unique_name()[1:].replace(".", "_")
    path = "/org/freedesktop/portal/desktop/request/%s/%s" % (sender, token)
    subscription = [0]

    def handler(_conn, _sender, _path, _iface, _signal, params):
        bus.signal_unsubscribe(subscription[0])
        code, results = params.unpack()
        on_response(code, results)

    subscription[0] = bus.signal_subscribe(
        "org.freedesktop.portal.Desktop", "org.freedesktop.portal.Request", "Response",
        path, None, Gio.DBusSignalFlags.NO_MATCH_RULE, handler)
    call_args[-1]["handle_token"] = GLib.Variant("s", token)
    bus.call_sync("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
                  "org.freedesktop.portal.ScreenCast", method,
                  GLib.Variant(SIGNATURES[method], tuple(call_args)), None,
                  Gio.DBusCallFlags.NONE, -1, None)

def read_token():
    try:
        with open(args.token_file) as handle:
            return handle.read().strip() or None
    except OSError:
        return None

def write_token(token):
    try:
        os.makedirs(os.path.dirname(args.token_file), mode=0o700, exist_ok=True)
        fd = os.open(args.token_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(token)
    except OSError:
        pass

def on_session(code, results):
    if code != 0:
        # The desktop's portal backend starts on demand: the first call can fail
        # while it comes up. One more try after a second.
        if not state.get("retried"):
            state["retried"] = True
            GLib.timeout_add(1000, start_portal)
            return
        return stop("the screen-cast portal refused a session (%d)" % code)
    state["session"] = results["session_handle"]
    options = {
        # 1: a monitor, 2: a window (the user picks it in the desktop's dialog).
        "types": GLib.Variant("u", 2 if args.source == "window" else 1),
        "multiple": GLib.Variant("b", False),
        "cursor_mode": GLib.Variant("u", 2),
        "persist_mode": GLib.Variant("u", 2),
    }
    token = read_token()
    if token:
        options["restore_token"] = GLib.Variant("s", token)
    portal_call("SelectSources", [state["session"], options], on_selected)

def on_selected(code, _results):
    if code != 0:
        return stop("the screen-cast portal refused the %s (%d)" % (args.source, code))
    if not read_token():
        status("consent")
    portal_call("Start", [state["session"], "", {}], on_started)

def on_started(code, results):
    if code == 1:
        return stop("screen sharing was refused on the desktop")
    if code != 0:
        return stop("screen sharing was cancelled on the desktop")
    if results.get("restore_token"):
        write_token(results["restore_token"])
    node_id = results["streams"][0][0]
    screen = dict(results["streams"][0][1]).get("size")
    reply, fds = bus.call_with_unix_fd_list_sync(
        "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.ScreenCast", "OpenPipeWireRemote",
        GLib.Variant("(oa{sv})", (state["session"], {})), None,
        Gio.DBusCallFlags.NONE, -1, None, None)
    fd = fds.get(reply.unpack()[0])
    run_pipeline("pipewiresrc name=src fd=%d path=%d do-timestamp=true keepalive-time=1000" % (fd, node_id),
                 screen, window=args.source == "window")

def start_portal():
    global bus
    try:
        bus = bus or Gio.bus_get_sync(Gio.BusType.SESSION, None)
        portal_call("CreateSession",
                    [{"session_handle_token": GLib.Variant("s", "funny_stream_%d_%d" % (os.getpid(), counter[0]))}],
                    on_session)
    except Exception as error:  # noqa: BLE001
        stop("the screen-cast portal is not available: %s" % error)
    return False

def on_stdin(_fd, _condition):
    stop("the runner went away")
    return False

GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: (stop(), False)[1])
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, lambda: (stop(), False)[1])
# Only a hang-up means the runner went away: an empty pipe can still poll as readable.
GLib.unix_fd_add_full(GLib.PRIORITY_DEFAULT, sys.stdin.fileno(),
                      GLib.IOCondition.HUP | GLib.IOCondition.ERR, on_stdin)

if args.backend == "portal":
    GLib.idle_add(start_portal)
else:
    def start_x11():
        screen = None
        try:
            gi.require_version("Gdk", "3.0")
            from gi.repository import Gdk
            display = Gdk.Screen.get_default()
            screen = (display.get_width(), display.get_height())
        except Exception:  # noqa: BLE001
            pass
        run_pipeline("ximagesrc use-damage=false show-pointer=true", screen)
        return False

    def start_x11_window():
        # xwininfo waits for the user's click on a window, like the portal's dialog.
        status("consent")
        try:
            picked = subprocess.run(["xwininfo"], stdin=subprocess.DEVNULL, capture_output=True,
                                    text=True, timeout=120)
        except FileNotFoundError:
            return stop("picking a window needs xwininfo (x11-utils)")
        except subprocess.TimeoutExpired:
            return stop("no window was picked")
        found = re.search(r"Window id: (0x[0-9a-fA-F]+)", picked.stdout or "")
        if picked.returncode != 0 or not found:
            return stop("no window was picked")
        size = None
        width = re.search(r"Width: (\d+)", picked.stdout)
        height = re.search(r"Height: (\d+)", picked.stdout)
        if width and height:
            size = (int(width.group(1)), int(height.group(1)))
        run_pipeline("ximagesrc xid=%d use-damage=false show-pointer=true" % int(found.group(1), 16), size)
        return False

    GLib.idle_add(start_x11_window if args.source == "window" else start_x11)
loop.run()
`;
