"""Dash hands: keys, windows and clicks for the hands-free voice mode.
Every step checks which window is in front first, so nothing lands in the wrong app."""
import ctypes
import difflib
import json
import os
import re
import time
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32.GetForegroundWindow.restype = wintypes.HWND
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]


class Failed(Exception):
    """A step that could not be done; the message is shown to the user and the rest of the chain is dropped."""


# ---- keys ----

class KeyInput(ctypes.Structure):
    _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD), ("flags", wintypes.DWORD), ("time", wintypes.DWORD),
                ("extra", ctypes.c_size_t)]


class Input(ctypes.Structure):
    class Any(ctypes.Union):
        _fields_ = [("ki", KeyInput), ("size", ctypes.c_byte * 32)]
    _fields_ = [("type", wintypes.DWORD), ("any", Any)]


def send(keys):
    """keys: (virtual key, unicode unit, flags). Returns how many Windows accepted."""
    events = (Input * len(keys))()
    for e, (vk, unit, flags) in zip(events, keys):
        e.type = 1
        e.any.ki = KeyInput(vk, unit, flags, 0, 0)
    return user32.SendInput(len(keys), events, ctypes.sizeof(Input))


VK = {"ctrl": 0x11, "shift": 0x10, "alt": 0x12, "win": 0x5B, "enter": 0x0D, "tab": 0x09, "escape": 0x1B, "space": 0x20,
      "backspace": 0x08, "delete": 0x2E, "up": 0x26, "down": 0x28, "left": 0x25, "right": 0x27, "home": 0x24, "end": 0x23,
      "pageup": 0x21, "pagedown": 0x22}
EXTENDED = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2E, 0x5B}


def press(combo, times=1):
    codes = [VK.get(k) or ord(k.upper()) for k in combo.split("+")]
    ext = lambda c: 1 if c in EXTENDED else 0
    for _ in range(times):
        send([(c, 0, ext(c)) for c in codes] + [(c, 0, ext(c) | 2) for c in reversed(codes)])
        if times > 1:
            time.sleep(0.004)


def press_vk(vk, times=1):
    for _ in range(times):
        send([(vk, 0, 0), (vk, 0, 2)])


def write(text, window=None):
    """Types characters directly, so the clipboard is never touched. Never presses Enter.
    Returns False when another window came to the front, so words never land in the wrong app."""
    window = window or user32.GetForegroundWindow()
    end = time.time() + 2
    while time.time() < end and any(user32.GetAsyncKeyState(k) & 0x8000 for k in (0x10, 0x11, 0x12, 0x5B, 0x5C)):
        time.sleep(0.01)  # a held Ctrl, Alt, Shift or Win would turn the letters into shortcuts
    units = memoryview(text.encode("utf-16-le")).cast("H")
    for i in range(0, len(units), 20):
        if user32.GetForegroundWindow() != window:
            return False
        keys = [(0, u, f) for u in units[i:i + 20] for f in (4, 6)]  # unicode down, unicode up
        if send(keys) != len(keys):
            raise Failed("Windows blocked typing here (an app running as administrator?)")
        time.sleep(0.005)
    return True


# ---- windows ----

def title(hwnd):
    buf = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(hwnd, buf, 512)
    return buf.value


def exe(hwnd):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    h = kernel32.OpenProcess(0x1000, False, pid.value)
    if not h:
        return ""
    try:
        buf, n = ctypes.create_unicode_buffer(600), wintypes.DWORD(600)
        return os.path.basename(buf.value).lower() if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)) else ""
    finally:
        kernel32.CloseHandle(h)


def squash(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def is_app(hwnd, name):
    n = squash(name)
    return bool(hwnd) and (n in squash(exe(hwnd)) or squash(exe(hwnd).replace(".exe", "")) == n or n in squash(title(hwnd)))


def bring_to_front(hwnd):
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, 9)
    me = kernel32.GetCurrentThreadId()
    other = user32.GetWindowThreadProcessId(user32.GetForegroundWindow(), None)
    user32.AttachThreadInput(me, other, True)
    user32.SetForegroundWindow(hwnd)
    user32.AttachThreadInput(me, other, False)


def wait_for(name, seconds=10, patience=1.5):
    """Waits until the app just opened is really in front, and helps it there."""
    start, found = time.time(), []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def look(hwnd, _):
        if user32.IsWindowVisible(hwnd) and title(hwnd) and is_app(hwnd, name):
            found.append(hwnd)
        return True

    while time.time() - start < seconds:
        if is_app(user32.GetForegroundWindow(), name):
            time.sleep(0.4)
            return
        if time.time() - start >= patience:
            found.clear()
            user32.EnumWindows(look, 0)
            if found:
                bring_to_front(found[0])
        time.sleep(0.2)
    raise Failed(f"{name} did not come to the front")


# ---- go to a person or channel ----
# %APPDATA%\dash\people.json: {"team": "T...", "list": [{"name", "id", "kind": "user" or "channel"}]}.
# A closed list is what makes names work: whatever was heard is matched, by sound, to someone who exists.

PEOPLE = os.path.join(os.environ.get("APPDATA", ""), "dash", "people.json")
_people = (0, "", [])


class Choose(Exception):
    """More than one person fits: options is a list of entries to pick from."""


def people():
    global _people
    try:
        at = os.path.getmtime(PEOPLE)
        if at != _people[0]:
            with open(PEOPLE, encoding="utf-8") as f:
                d = json.load(f)
            _people = (at, d["team"], [p for p in d["list"] if re.fullmatch(r"[A-Z0-9]+", p["id"]) and p["kind"] in ("user", "channel")])
    except (OSError, ValueError, KeyError):
        pass
    return _people[2]


def words(name):
    return re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()


def sound(text):
    """Rough consonant skeleton: a name and the word it was misheard as become the same code."""
    t = words(text)
    for a, b in ((r"[ct]i(?=on|an)|sh|ch|sch", "X"), ("ph", "f"), ("ck", "k"), (r"c(?=[eiy])", "s"), ("x", "ks"), (r"\b[aeiouy]+", "A")):
        t = re.sub(a, b, t)
    t = re.sub(r"[aeiouyh ]", "", t).upper().translate(str.maketrans("DBGCQZVWJ", "TPKKKSFFX"))
    return re.sub(r"(.)\1+", r"\1", t)


def alike(a, b):
    r = lambda x, y: difflib.SequenceMatcher(None, x, y).ratio()
    return 0.55 * r(sound(a), sound(b)) + 0.45 * r(words(a), words(b))


def who(heard, among=None):
    """The person or channel meant. Raises Choose when unsure between some, Failed when nobody fits."""
    heard = words(re.sub(r"['\u2019]s\b", "", heard))
    channel = bool(re.search(r"\bchannel\b", heard))
    heard = re.sub(r"\b(channel|dm|chat)\b", "", heard).strip()
    if not heard:
        raise Failed("Go to whom?")
    scored = []
    for p in among or people():
        full = words(p["name"])
        s = alike(heard, full)
        if p["kind"] == "user":
            s = max([s, alike(heard, full.split()[0])] + [alike(heard, w) - 0.02 for w in full.split()[1:] if len(w) > 2])
        scored.append((s - (0.12 if (p["kind"] == "channel") != channel else 0), p))
    scored.sort(key=lambda x: -x[0])
    if not scored or scored[0][0] < 0.66:
        near = f'. Closest is {scored[0][1]["name"]}' if scored and scored[0][0] > 0.45 else ""
        raise Failed(f'Nobody called "{heard}"{near}')
    # Equally good, or not sure enough: ask rather than open the wrong person's chat.
    ties = [p for s, p in scored if scored[0][0] - s < (0.03 if scored[0][0] > 0.75 else 0.12) and s > 0.55]
    if len(ties) > 1:
        raise Choose(ties[:3])
    return scored[0][1]


def goto(p):
    """Slack's own link opens the chat directly: no search box, nothing typed. The window title confirms it."""
    os.startfile(f"slack://{p['kind']}?team={_people[1]}&id={p['id']}")
    end = time.time() + 12
    while time.time() < end:
        time.sleep(0.15)
        hwnd = user32.GetForegroundWindow()
        if exe(hwnd) == "slack.exe" and squash(title(hwnd).split(" - ")[0]).startswith(squash(p["name"])):
            time.sleep(0.3)
            return p["name"]
        if end - time.time() < 10 and exe(hwnd) != "slack.exe":
            try:
                wait_for("Slack", 0.5, 0)
            except Failed:
                pass
    raise Failed(f"Slack did not open {p['name']}")


# ---- click something by its name, through Windows' accessibility interface ----

RISKY = re.compile(r"\b(send|post|submit|pay|buy|purchase|order|checkout|check out|place|delete|remove|erase|discard|publish|confirm|transfer|"
                   r"merge|approve|accept|agree|share|invite|leave|sign ?out|log ?out|call|huddle|deploy|archive|block|unsubscribe|install)\b", re.I)
CLICKABLE = {50000, 50002, 50003, 50004, 50005, 50007, 50011, 50013, 50019, 50024, 50029, 50031}  # button, checkbox, combo, edit, link, list item, menu item, radio, tab, tree item, data item, split button
_uia = None


def find(name):
    global _uia
    if _uia is None:
        import comtypes.client
        mod = comtypes.client.GetModule("UIAutomationCore.dll")
        _uia = (comtypes.client.CreateObject("{ff48dba4-60ef-4201-aa87-54103eef594e}", interface=mod.IUIAutomation), mod)
    uia, mod = _uia
    cache = uia.CreateCacheRequest()
    for p in (30005, 30003, 30001):  # name, control type, rectangle
        cache.AddProperty(p)
    root = uia.ElementFromHandle(user32.GetForegroundWindow())
    on_screen = uia.CreateAndCondition(uia.CreatePropertyCondition(30022, False), uia.CreatePropertyCondition(30010, True))
    items = root.FindAllBuildCache(4, on_screen, cache)
    want, best = name.lower().strip(), (0, None, "")
    for i in range(items.Length):
        e = items.GetElement(i)
        label = (e.CachedName or "").strip()
        if not label or e.CachedControlType not in CLICKABLE:
            continue
        low = label.lower()
        score = 1 if low == want else 0.9 if low.startswith(want + " ") else 0.85 if re.search(rf"\b{re.escape(want)}\b", low[:80]) \
            else difflib.SequenceMatcher(None, want, low).ratio() * 0.9
        if score > best[0]:
            best = (score, e, label)
    if best[0] < 0.7:
        raise Failed(f'Nothing called "{name}" to click here')
    return best[1], best[2][:60]


def click(element):
    r = element.CachedBoundingRectangle
    x, y = (r.left + r.right) // 2, (r.top + r.bottom) // 2
    user32.SetCursorPos(x, y)
    time.sleep(0.05)
    user32.mouse_event(2, 0, 0, 0, 0)
    user32.mouse_event(4, 0, 0, 0, 0)
