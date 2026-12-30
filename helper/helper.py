"""Dash Windows helper.

Prints one JSON event per line on stdout:
  {"type": "media", ...}    now playing (any app that shows in the Windows media flyout)
  {"type": "toast", ...}    a new Windows notification (Slack, Teams, Outlook, ...)
  {"type": "privacy", ...}  microphone / camera in use
Reads one JSON command per line on stdin: {"cmd": "play_pause" | "next" | "previous"}.
"""
import asyncio
import base64
import json
import re
import sys
import threading
import winreg

from winrt.windows.media.control import (
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
)
from winrt.windows.foundation import Size
from winrt.windows.storage.streams import Buffer, InputStreamOptions
from winrt.windows.ui.notifications import KnownNotificationBindings, NotificationKinds
from winrt.windows.ui.notifications.management import UserNotificationListener, UserNotificationListenerAccessStatus

SKIP_TOAST_APPS = set()  # Claude toasts pass through: Dash keeps chat ones and drops Code-session duplicates


def emit(event):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


# ---- media ----

async def read_art(props):
    try:
        stream = await props.thumbnail.open_read_async()
        size = stream.size
        if not size or size > 2_000_000:
            return None
        buf = Buffer(size)
        await stream.read_async(buf, size, InputStreamOptions.READ_AHEAD)
        return f"data:{stream.content_type or 'image/png'};base64," + base64.b64encode(bytes(buf)).decode()
    except Exception:
        return None


async def media_loop(manager, state):
    last = None
    while True:
        try:
            session = manager.get_current_session()
            state["session"] = session
            if session is None:
                event = {"type": "media", "title": None}
            else:
                props = await session.try_get_media_properties_async()
                playing = session.get_playback_info().playback_status == Status.PLAYING
                event = {"type": "media", "title": props.title, "artist": props.artist, "album": props.album_title,
                         "app": session.source_app_user_model_id, "playing": playing}
                # Position and length for the scrubber; the island advances it locally between updates.
                try:
                    tl = session.get_timeline_properties()
                    event["duration"] = round(tl.end_time.total_seconds(), 1)
                    event["position"] = round(tl.position.total_seconds(), 1)
                except Exception:
                    pass
            key = (event.get("title"), event.get("artist"), event.get("playing"), round(event.get("position", 0) / 5))
            if key != last:
                if event.get("title") and (last is None or key[:2] != last[:2]):
                    event["art"] = await read_art(props)  # only when the track changes
                emit(event)
                last = key
        except Exception as e:
            emit({"type": "error", "where": "media", "message": str(e)})
        await asyncio.sleep(1)


async def run_command(state, cmd):
    session = state.get("session")
    if session is None:
        return
    if isinstance(cmd, dict) and cmd.get("seek") is not None:  # seconds into the track
        await session.try_change_playback_position_async(int(float(cmd["seek"]) * 10_000_000))
        return
    action = {"play_pause": session.try_toggle_play_pause_async,
              "next": session.try_skip_next_async,
              "previous": session.try_skip_previous_async}.get(cmd)
    if action:
        await action()


# ---- notifications ----

def toast_text(n):
    # Older-style toasts throw "Not implemented" here; they still show, with the app name only.
    try:
        binding = n.notification.visual.get_binding(KnownNotificationBindings.toast_generic)
        return [t.text for t in binding.get_text_elements()] if binding else []
    except Exception:
        return []


def app_name(n):
    try:
        return n.app_info.display_info.display_name
    except Exception:
        return "App"


LOGOS = {}  # app name -> data URL or None; Windows only hands out logos for some apps (not Slack)


async def app_logo(n, app):
    if app not in LOGOS:
        try:
            stream = await n.app_info.display_info.get_logo(Size(64, 64)).open_read_async()
            buf = Buffer(stream.size)
            await stream.read_async(buf, stream.size, InputStreamOptions.READ_AHEAD)
            LOGOS[app] = f"data:{stream.content_type};base64," + base64.b64encode(bytes(buf)).decode()
        except Exception:
            LOGOS[app] = None
    return LOGOS[app]


def sender_and_message(app, text):
    """Toasts are [title, line, ...]. A DM title is the sender. Slack channels (#name) and WhatsApp groups
    put the sender at the start of the message as "Name: text"; pull it out so the island shows who wrote."""
    title = text[0] if text else app
    message = " ".join(" ".join(text[1:]).split())
    where = app
    first_line = text[1].split("\n")[0] if len(text) > 1 else ""  # bot posts have "Label: value" lines further down
    m = re.match(r"^([^:]{1,40}):\s+(.+)$", first_line) and re.match(r"^([^:]{1,40}):\s+(.+)$", message)
    if m and (title.startswith("#") or app.startswith("WhatsApp")):
        where, title, message = f"{app}  {title}", m.group(1), m.group(2)
    elif title.startswith("#"):
        where = f"{app}  {title}"
    return title, message, where


async def toast_loop():
    listener = UserNotificationListener.current
    if listener.get_access_status() != UserNotificationListenerAccessStatus.ALLOWED:
        if await listener.request_access_async() != UserNotificationListenerAccessStatus.ALLOWED:
            emit({"type": "error", "where": "toast", "message": "notification access denied"})
            return
    seen = None
    while True:
        try:
            items = await listener.get_notifications_async(NotificationKinds.TOAST)
            ids = {n.id for n in items}
            if seen is not None:
                for n in items:
                    if n.id in seen:
                        continue
                    app = app_name(n)
                    if app in SKIP_TOAST_APPS:
                        continue
                    title, message, where = sender_and_message(app, toast_text(n))
                    emit({"type": "toast", "app": app, "title": title, "body": message, "where": where,
                          "logo": await app_logo(n, app)})
            seen = ids
        except Exception as e:
            emit({"type": "error", "where": "toast", "message": str(e)})
        await asyncio.sleep(2)


# ---- microphone / camera in use (same source as the Windows privacy indicator) ----

STORE = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore"


def apps_using(capability):
    users = []

    def scan(path):
        try:
            key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, path)
        except OSError:
            return
        with key:
            i = 0
            while True:
                try:
                    name = winreg.EnumKey(key, i)
                except OSError:
                    break
                i += 1
                if name == "NonPackaged":
                    scan(path + "\\NonPackaged")
                    continue
                try:
                    with winreg.OpenKey(key, name) as app:
                        start = winreg.QueryValueEx(app, "LastUsedTimeStart")[0]
                        stop = winreg.QueryValueEx(app, "LastUsedTimeStop")[0]
                    if start and not stop:
                        users.append(name.split("#")[-1].split("_")[0])
                except OSError:
                    pass

    scan(f"{STORE}\\{capability}")
    return users


async def privacy_loop():
    last = None
    while True:
        mic, cam = apps_using("microphone"), apps_using("webcam")
        state = (tuple(mic), tuple(cam))
        if state != last:
            emit({"type": "privacy", "mic": mic, "camera": cam})
            last = state
        await asyncio.sleep(2)


# ---- main ----

async def main():
    manager = await Manager.request_async()
    state = {}
    loop = asyncio.get_running_loop()
    commands = asyncio.Queue()

    def read_stdin():
        for line in sys.stdin:
            try:
                msg = json.loads(line)
                loop.call_soon_threadsafe(commands.put_nowait, {"seek": msg["seek"]} if "seek" in msg else msg["cmd"])
            except Exception:
                pass

    threading.Thread(target=read_stdin, daemon=True).start()

    async def command_loop():
        while True:
            try:
                await run_command(state, await commands.get())
            except Exception as e:
                emit({"type": "error", "where": "command", "message": str(e)})

    await asyncio.gather(media_loop(manager, state), toast_loop(), privacy_loop(), command_loop())


asyncio.run(main())
