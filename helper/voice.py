"""Dash voice. Whisper (open source, MIT) running on this laptop: works offline, no audio or text leaves it.

Hold Right Ctrl, speak, let go: the words are typed where the cursor is, in any app.
   Start with "Hey Dash" and it is taken as a command instead.
"listen" on stdin (Ctrl+Alt+J): takes one spoken command and stops by itself when you do.
"wake on": listens all the time for "Hey Dash" or "Jarvis", on whichever microphone gives sound.

Hands-free ("session on"): keeps listening until you say "stop listening". Commands go to Dash, which sends back steps
("do goto Sam"); after "start typing" everything you say is typed until "stop typing".

stdin, one per line:  listen | retry | session on|off|toggle | do <step> | pick <number> | stop | wake on|off | pause | resume | names Slack, WhatsApp, ... | volume up|down|mute
stdout, one JSON event per line: starting, listening, level, thinking, heard, typed, timeout, silent, moved, error,
   session (on, off), mode (typing, commands), ask (a question to answer aloud), note.

Nothing is saved: audio stays in memory and is dropped once it has been turned into text.
Tests: DASH_VOICE_WAV=file.wav (16 kHz mono) replaces the microphone. "say <text>" on stdin types text.
"""
import ctypes
import gc
import json
import os
import queue
import re
import sys
import threading
import time
import wave
from pathlib import Path

import numpy as np
import sounddevice as sd

import hands

RATE = 16000
CHUNK = 800            # 50 ms
MODELS = Path(__file__).parent / "models"
FAST, GOOD = "base.en", "small.en"  # measured here: 0.5 s and about 2 s per sentence; GOOD copes better with accents
KEEP_MODEL = 600       # seconds the model stays in memory after its last use
HOLD_KEY = 0xA3        # Right Ctrl
SILENT = 8 / 32768     # a live microphone always has more noise than this
MAX_COMMAND, MAX_DICTATION = 8, 300  # seconds
WAKE = re.compile(r"^\W*(?:(?:hey|hi|okay|ok)\W+)?(?:dash|jarvis)\b\W*", re.I)
WAKE_STRICT = re.compile(r"^\W*(?:(?:hey|hi|okay|ok)\W+(?:dash|jarvis)|jarvis)\b\W*", re.I)

user32 = ctypes.WinDLL("user32", use_last_error=True)
out_lock = threading.Lock()


def emit(kind, text="", n=0):
    with out_lock:
        sys.stdout.write(json.dumps({"type": kind, "text": text, "n": round(float(n), 2)}) + "\n")
        sys.stdout.flush()


# ---- speech to text ----

class Whisper:
    def __init__(self, name):
        self.name, self.model, self.used, self.names = name, None, 0, ""
        self.lock = threading.Lock()

    def load(self):
        with self.lock:
            self.used = time.time()
            if self.model is None:
                os.environ["HF_HUB_OFFLINE"] = "1"  # the model is a local folder; never go looking online
                from faster_whisper import WhisperModel
                self.model = WhisperModel(str(MODELS / self.name), device="cpu", compute_type="int8", cpu_threads=min(14, os.cpu_count()), local_files_only=True)

    def text(self, audio, command):
        if len(audio) < RATE * 0.3:
            return ""
        self.load()
        with self.lock:
            # The app names steer it to "Slack" rather than "slag".
            team = ", ".join(p["name"].split()[0] for p in hands.people() if p["kind"] == "user")
            prompt = f"Open {self.names}. Next song. Take a screenshot. Message {team}. Go to {team.split(',')[0] or 'Sam'}'s DM." if command and self.names else None
            parts, _ = self.model.transcribe(
                audio, language="en", beam_size=1 if command else 5, initial_prompt=prompt, hotwords=None if command else f"{self.names}, {team}",
                vad_filter=True, condition_on_previous_text=False, without_timestamps=True)
            said = " ".join(p.text.strip() for p in parts if p.no_speech_prob < 0.8)
            self.used = time.time()
        return said.strip()

    def rest(self):
        """Gives the memory back when voice has not been used for a while."""
        with self.lock:
            if self.model is not None and time.time() - self.used > KEEP_MODEL:
                self.model = None
                gc.collect()


# ---- microphone ----

class Mic:
    """Yields 50 ms chunks from a microphone that really delivers sound. The Windows default can be silent
    (muted by a laptop key, lid closed), so other microphones are tried."""
    remembered = None

    def __init__(self):
        self.name, self.stream, self.q = None, None, queue.Queue()

    def candidates(self):
        default = sd.query_devices(kind="input")
        same_api = [d for d in sd.query_devices() if d["max_input_channels"] > 0 and d["hostapi"] == default["hostapi"]
                    and "Sound Mapper" not in d["name"]]
        others = [d for d in same_api if d["name"] != default["name"]]
        first = [d for d in others if d["name"] == Mic.remembered]
        return first + [default] + [d for d in others if d not in first]

    def open(self, stop):
        wav = os.environ.get("DASH_VOICE_WAV")
        if wav:
            with wave.open(wav) as w:
                data = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
            threading.Thread(target=self.play, args=(data,), daemon=True).start()
            self.name = "recording"
            return True
        for i, d in enumerate(self.candidates()):
            is_default = d["name"] == sd.query_devices(kind="input")["name"]
            q = queue.Queue()
            try:
                s = sd.InputStream(samplerate=RATE, blocksize=CHUNK, channels=1, dtype="float32", device=d["index"],
                                   callback=lambda data, *_, q=q: q.put(data[:, 0].copy()))
                s.start()
            except Exception:
                continue
            until = time.time() + (0.5 if is_default else 2.5)  # Bluetooth needs a moment to connect
            while time.time() < until and not stop():
                try:
                    chunk = q.get(timeout=0.1)
                except queue.Empty:
                    continue
                if np.abs(chunk).max() > SILENT:
                    self.stream, self.q, self.name = s, q, d["name"]
                    q.put(chunk)
                    Mic.remembered = None if is_default else d["name"]
                    return True
            s.close()
            if stop():
                return False
        return False

    def play(self, data):
        for i in range(0, len(data) + RATE * 20, CHUNK):
            c = data[i:i + CHUNK]
            self.q.put(np.pad(c, (0, CHUNK - len(c))))
            time.sleep(CHUNK / RATE)

    def read(self):
        try:
            return self.q.get(timeout=2)
        except queue.Empty:
            return None  # unplugged

    def close(self):
        if self.stream:
            self.stream.close()


# ---- typing into the app in front ----

def type_text(text, window=None):
    text = " ".join(text.split()) + " "  # the space keeps the next dictation apart
    if hands.write(text, window):
        return True
    emit("moved", text.strip())  # you switched windows: Dash copies it for you instead
    return False


def volume(how):
    hands.press_vk({"mute": 0xAD, "down": 0xAE}.get(how, 0xAF), 1 if how == "mute" else 5)  # each press is 2%


# ---- hands-free: what you can say at any time, as a sentence of its own ----

def only(*phrases):
    return re.compile(r"(?:" + "|".join(phrases) + r")", re.I)


OFF = only("stop listening", "close off", "close it off", "turn off", "turn it off", "switch off", "go to sleep", "hands free off", "stop dash", "stop hands free")
STOP_TYPING = only("(?:stop|end|finish) (?:typing|dictat\\w+)")
SEND = only("send", "send it", "send that", "send (?:the|this) message", "send now", "press enter", "hit enter")
CANCEL = only("cancel", "cancel that", "no", "don't", "do not", "wait", "don't send", "don't send it")
YES = only("yes", "yeah", "yep", "yes please", "do it", "confirm", "go ahead", "okay", "ok")
SCRATCH = only("scratch that", "delete that", "remove that", "undo that")
NEW_LINE = only("new line", "next line", "new paragraph")
# "...at five. Send it." in one breath
TAIL = re.compile(r"^(.*[.,;?!])\s*((?:send it|send that|stop typing|new line))[.!]?$", re.I | re.S)
# The name in "open Slack, go to Sam's DM and start typing"
TO_WHOM = re.compile(r"\b(?:go to|message|text|ping|dm|open)(?: the)? ((?:(?!\b(?:go to|open)\b)[^,.])+?)(?:['\u2019]?s)?(?: (?:d\.?m\.?s?|chat|channel))?(?:\W*$|[,.]| and )", re.I)
SEND_WAIT, YES_WAIT = 2.5, 15  # seconds


# ---- the jobs ----

class Voice:
    def __init__(self):
        self.fast, self.good = Whisper(FAST), Whisper(GOOD)
        self.last = None  # the last command's audio, until the next one
        self.wake = self.paused = self.stopped = False
        self.jobs = queue.Queue()
        self.session = self.typing = self.speaking = self.broken = self.recording = self.mic_on = False
        self.called = 0      # "Hey Dash" was just said: the next sentence until this time is a command
        self.picked = ""     # an answer clicked instead of spoken
        self.listener = None
        self.pending = None  # (run at, or None to wait for a yes; until; what to do; window)
        self.choice = None   # (people to pick from, steps waiting for the answer)
        self.typed = []      # lengths of what was typed, for "scratch that"

    def record(self, mode, quit_when, limit):
        """mode: dictate (until quit_when) or command (until you stop talking). Returns audio or None."""
        mic = Mic()
        self.recording = True  # the always-on listener ignores what is said meanwhile
        try:
            if not mic.open(quit_when):
                if not quit_when():
                    emit("silent")
                return None
            if not self.choice:  # the question stays on screen while you answer it
                emit("listening", mic.name)
            chunks, noise, talking, quiet, level_at = [], None, 0, 0, 0
            start = time.time()
            while not quit_when():
                c = mic.read()
                if c is None:
                    break
                loud = float(np.sqrt(np.mean(c * c)))
                if time.time() - level_at > 0.09:
                    emit("level", n=min(100, 100 * float(np.abs(c).max()) ** 0.5))
                    level_at = time.time()
                chunks.append(c)
                if mode != "dictate":
                    # Quietest recent moment is the room; speech is clearly above it.
                    noise = loud if noise is None else min(loud, noise * 1.02 + 1e-6)
                    speech = loud > max(noise * 3, 0.004)
                    talking += speech
                    quiet = 0 if speech else quiet + 1
                    if talking >= 4 and quiet >= 14:  # 0.7 s of quiet after at least 0.2 s of speech
                        break
                if len(chunks) * CHUNK / RATE > limit:
                    break
            if mode == "dictate" and time.time() - start < 0.3:
                return None
            if mode != "dictate" and talking < 4:
                return None
            return np.concatenate(chunks) if chunks else None
        finally:
            mic.close()
            self.recording = False

    def command(self):
        emit("starting")
        threading.Thread(target=self.fast.load, daemon=True).start()  # load while you speak
        self.stopped = False
        audio = self.record("command", lambda: self.stopped, MAX_COMMAND)
        if self.stopped:
            return
        if audio is None:
            emit("timeout")
            return
        emit("thinking")
        self.last = audio
        text = WAKE.sub("", self.fast.text(audio, True))
        emit("heard", text, 1) if text else self.retry()

    def retry(self):
        """Dash did not know that command: listen to the same audio again with the better model."""
        audio, self.last = self.last, None
        text = "" if audio is None else WAKE.sub("", self.good.text(audio, True))
        if text:
            emit("heard", text)
        elif not self.session:
            emit("timeout")

    def dictate(self, held):
        emit("starting")
        threading.Thread(target=self.good.load, daemon=True).start()
        audio = self.record("dictate", lambda: not held(), MAX_DICTATION)
        window = user32.GetForegroundWindow()  # where you were when you let go
        if audio is None or self.cancelled:
            emit("typed")
            return
        emit("thinking")
        text = self.good.text(audio, False)
        spoken = WAKE_STRICT.match(text)
        if spoken and text[spoken.end():]:
            emit("heard", text[spoken.end():])
        elif text and type_text(text, window):
            emit("typed", str(len(text)))
        else:
            emit("typed")

    # ---- hands-free ----

    def capture(self):
        """One microphone kept open for hands-free and for "Hey Dash"; cuts the sound into sentences."""
        alive = lambda: self.session or self.wake
        told = False
        while alive():
            mic = Mic()
            if not mic.open(lambda: not alive()):
                if self.session:
                    self.session = False
                    emit("silent")
                    emit("session", "off")
                elif self.wake and not told:
                    told = True  # say it once, then keep trying quietly
                    emit("silent", "wake")
                for _ in range(50):
                    if self.wake and not self.session:
                        time.sleep(0.1)
                continue
            told, self.mic_on = False, True
            if self.session:
                emit("session", "on")
            chunks, noise, talking, quiet = [], None, 0, 0
            while alive():
                c = mic.read()
                if c is None:
                    break  # unplugged: choose a microphone again
                if self.paused or self.recording:  # another app is using the microphone: a meeting is not for Dash
                    chunks, talking, self.speaking = [], 0, False
                    continue
                loud = float(np.sqrt(np.mean(c * c)))
                noise = loud if noise is None else min(loud, noise * 1.02 + 1e-6)
                speech = loud > max(noise * 3, 0.004)
                chunks.append(c)
                talking += speech
                quiet = 0 if speech else quiet + 1
                self.speaking = talking >= 4
                if self.speaking and (quiet >= 14 or len(chunks) * CHUNK > 25 * RATE):
                    self.jobs.put(("audio", np.concatenate(chunks), user32.GetForegroundWindow()))
                    chunks, talking, self.speaking = [], 0, False
                elif not self.speaking and quiet >= 14:
                    chunks, talking = chunks[-8:], 0
            self.mic_on = False
            mic.close()

    def listen_on(self):
        if not (self.listener and self.listener.is_alive()):
            self.listener = threading.Thread(target=self.capture, daemon=True)
            self.listener.start()

    def for_dash(self, audio):
        """Only "Hey Dash" is on: everything that does not start with it is dropped right here."""
        text = self.fast.text(audio, True)
        m = WAKE_STRICT.match(text)
        rest = text[m.end():] if m else text if time.time() < self.called else ""
        self.called = 0
        if rest:
            self.last = audio
            emit("heard", rest, 1)
        elif m:
            self.called = time.time() + 7
            emit("listening", "after Hey Dash")

    def start_session(self, on):
        if on == self.session:
            return
        self.session, self.typing, self.pending, self.choice, self.speaking = on, False, None, None, False
        if on:
            self.typed = []
            for w in (self.fast, self.good):
                threading.Thread(target=w.load, daemon=True).start()
            if self.mic_on:
                emit("session", "on")
            self.listen_on()
        else:
            emit("session", "off")

    def sentence(self, audio, window):
        """One thing you said while hands-free, and the window you said it to."""
        if not self.session:
            return self.for_dash(audio) if self.wake else None
        text = (self.good if self.typing else self.fast).text(audio, not self.typing)
        plain = re.sub(r"[^\w' ]+", " ", text.replace("\u2019", "'")).strip()
        plain = re.sub(r"\s+", " ", WAKE_STRICT.sub("", plain))
        if not plain:
            return
        if OFF.fullmatch(plain):
            return self.start_session(False)
        if self.choice:
            return self.chosen(plain)
        if self.pending:
            waiting_for_yes = self.pending[0] is None
            if CANCEL.fullmatch(plain):
                self.pending = None
                return emit("note", "Cancelled")
            if waiting_for_yes:
                if YES.fullmatch(plain):
                    return self.fire()
                self.pending = None  # you moved on: treat it as no
        if not self.typing:
            self.last = audio
            return emit("heard", text, 1)
        tail = TAIL.match(text)
        if tail:
            self.say(tail.group(1), window)
            plain = tail.group(2)
        if STOP_TYPING.fullmatch(plain):
            self.do("typing off")
        elif user32.GetForegroundWindow() != window and (SEND.fullmatch(plain) or SCRATCH.fullmatch(plain) or NEW_LINE.fullmatch(plain)):
            emit("note", "You switched windows, so I did nothing")
        elif SEND.fullmatch(plain):
            self.do("send")
        elif SCRATCH.fullmatch(plain):
            self.do("scratch")
        elif NEW_LINE.fullmatch(plain):
            self.do("press shift+enter")
        elif not tail:
            self.say(text, window)

    def say(self, text, window=None):
        window = window or user32.GetForegroundWindow()
        if type_text(text, window):
            self.typed.append((len(" ".join(text.split())) + 1, window))

    def fire(self):
        _, _, run, window = self.pending
        self.pending = None
        if user32.GetForegroundWindow() != window:
            return emit("note", "Another window came in front, so I stopped")
        run()

    def choose(self, options):
        self.choice = (options, [])
        emit("ask", "Which one? " + ", ".join(f'{i + 1} {p["name"]}' for i, p in enumerate(options)))
        if not self.session:  # a single command: listen once more for the answer
            self.stopped = False
            audio = self.record("command", lambda: self.stopped, MAX_COMMAND)
            said, self.picked = self.picked, ""
            if self.choice:
                self.chosen(said or ("" if audio is None else self.fast.text(audio, True)))

    def chosen(self, said):
        (options, steps), self.choice = self.choice, None
        # Only a bare number counts: the "to" in "go to ..." is not "two".
        m = re.fullmatch(r"\W*(?:the |number |option )?(?:(1|one|won|first)|(2|two|to|too|second)|(3|three|third)|(4|four|for|fourth))(?: one| please)?\W*", said, re.I)
        try:
            n = m.lastindex - 1 if m else -1
            p = options[n] if 0 <= n < len(options) else hands.who(said, options)
        except (hands.Failed, hands.Choose):
            self.broken = True
            return emit("note", "Cancelled")
        self.go(p)
        for s in steps:
            self.do(s)

    def person(self, heard):
        """Matches the name; if nobody fits for sure, the better model listens to the same sentence again."""
        try:
            return hands.who(heard)
        except (hands.Failed, hands.Choose):
            names = TO_WHOM.findall(self.good.text(self.last, True)) if self.last is not None else []
            if not names:
                raise
            return hands.who(names[-1])  # the last one: the sentence may begin with "open Slack"

    def go(self, p):
        try:
            emit("note", "Opened " + hands.goto(p))
        except hands.Failed as e:
            self.broken = True
            emit("note", str(e))

    def later(self, label, run, need_yes):
        """Things that cannot be taken back wait: a message for a moment, a risky click for your yes."""
        now = time.time()
        self.pending = (None if need_yes else now + SEND_WAIT, now + YES_WAIT, run, user32.GetForegroundWindow())
        emit("ask", f'{label}? Say yes or no' if need_yes else f'{label}. Say cancel to stop')

    def tick(self):
        if not self.pending:
            return
        at, until, *_ = self.pending
        if at and time.time() >= at and not self.speaking and self.jobs.empty():  # you may be saying "cancel" right now
            self.fire()
        elif not at and time.time() > until:
            self.pending = None
            emit("note", "No answer, so I left it")

    def do(self, step):
        """One step from Dash. After a failure the rest of the same sentence is skipped."""
        what, _, arg = step.partition(" ")
        if what == "begin":
            self.broken, self.choice = False, None
            return
        if self.choice:  # keep the rest of the sentence until you have answered
            self.choice[1].append(step)
            return
        if self.broken:
            return
        try:
            if what == "wait":
                hands.wait_for(arg)
            elif what == "goto":
                self.go(self.person(arg))
            elif what == "typing":
                self.typing = arg == "on" and self.session
                emit("mode", "typing" if self.typing else "commands")
            elif what == "say":
                self.say(arg)
            elif what == "press":
                combo, _, times = arg.partition(" ")
                hands.press(combo, int(times or 1))
            elif what == "scratch":
                if self.typed and self.typed[-1][1] == user32.GetForegroundWindow():
                    hands.press("backspace", self.typed.pop()[0])
                else:
                    emit("note", "Nothing to remove")
            elif what == "send":
                self.typed = []
                self.later("Sending", lambda: (hands.press("enter"), emit("note", "Sent")), False)
            elif what == "click":
                element, label = hands.find(arg)
                go = lambda: (hands.click(element), emit("note", "Clicked " + label))
                self.later(f'Click "{label}"', go, True) if hands.RISKY.search(label) else go()
        except hands.Choose as e:
            self.choose(e.args[0])
        except hands.Failed as e:
            self.broken = True
            emit("note", str(e))

    def watch_key(self):
        """Right Ctrl on its own. Pressing any other key while it is down means it was a shortcut."""
        down = False
        while True:
            now = bool(user32.GetAsyncKeyState(HOLD_KEY) & 0x8000)
            if now and not down:
                self.cancelled, self.held = False, True
                began = time.time()
                started = False
            elif now and down:
                if any(user32.GetAsyncKeyState(k) & 0x8000 for k in KEYS):
                    self.cancelled, self.held = True, False
                if not started and not self.cancelled and time.time() - began > 0.25:  # not just a tap
                    started = True
                    self.jobs.put("dictate")
            elif not now and down:
                self.held = False
            down = now
            time.sleep(0.02)

    held = cancelled = False

    def run(self):
        threading.Thread(target=self.watch_key, daemon=True).start()
        while True:
            try:
                if self.called and time.time() > self.called:
                    self.called = 0
                    emit("timeout")
                self.tick()
                try:
                    job = self.jobs.get(timeout=0.1 if self.session or self.pending or self.called else 5)
                except queue.Empty:
                    if self.session:
                        continue
                    self.fast.rest()
                    self.good.rest()
                    continue
                if isinstance(job, tuple):
                    if job[0] == "audio":
                        self.sentence(*job[1:])
                    elif job[0] == "pick":
                        if self.choice:
                            self.chosen(job[1])
                    else:
                        self.do(job[1])
                elif self.session and job in ("listen", "dictate"):
                    pass  # already listening
                elif job == "listen":
                    self.command()
                elif job == "retry":
                    self.retry()
                elif job == "dictate":
                    self.dictate(lambda: self.held)
            except Exception as e:
                emit("error", f"{type(e).__name__}: {e}")
                time.sleep(1)

    def stdin(self):
        for line in sys.stdin:
            cmd, _, arg = line.strip().partition(" ")
            if cmd == "listen":
                if self.jobs.empty():
                    self.jobs.put("listen")
            elif cmd == "session":
                self.start_session(not self.session if arg == "toggle" else arg == "on")
            elif cmd == "pick":
                if self.session:
                    self.jobs.put(("pick", arg))
                else:
                    self.picked, self.stopped = arg, True
            elif cmd == "do":
                self.jobs.put(("do", arg))
            elif cmd == "retry":
                self.jobs.put("retry")
            elif cmd == "stop":
                self.stopped = True
            elif cmd == "wake":
                self.wake = arg == "on"
                if self.wake:
                    threading.Thread(target=self.fast.load, daemon=True).start()
                    self.listen_on()
            elif cmd in ("pause", "resume"):
                self.paused = cmd == "pause"
            elif cmd == "names":
                self.fast.names = self.good.names = arg
            elif cmd == "volume":
                volume(arg)
            elif cmd == "say":
                type_text(arg)
        os._exit(0)  # Dash closed


# Letters, digits, arrows, function keys and the like: anything that makes Right Ctrl a shortcut.
KEYS = [*range(0x08, 0x10), *range(0x1B, 0x5B), *range(0x60, 0x88), *range(0xBA, 0xE0)]

if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))  # click positions in real pixels
    v = Voice()
    threading.Thread(target=v.run, daemon=True).start()
    v.stdin()
