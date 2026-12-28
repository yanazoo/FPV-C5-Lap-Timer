#!/usr/bin/env python3
"""Mock of the S3 firmware's HTTP API, for working on the web UI on a PC.

    python3 tools/mock_server.py [port]      (default 8000)

Serves data/ and answers /api/* from memory, with a WebSocket at /ws that
broadcasts what the firmware does (init, race_*, lap, settings, calib,
active_update, config_changed), so several browsers can be checked
against each other. GET /mock/lap?slot=N records a pass for slot N.
GET /mock/seed loads sample pilots and a stopped race (for screenshots).
A bad day: GET /mock/fail?path=/api/tour&n=2 fails the next n requests of a
path (mode=hang: never answered, mode=503: that status), /mock/stats counts the requests per path,
/mock/laps?n=600&slots=4 adds that many passes at once, MOCK_MAX_LAPS caps
the laps kept as the firmware's kMaxLaps does.
"""
import base64
import random
import hashlib
import json
import re
import os
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

# MOCK_DATA: serve another folder, e.g. the built page
# (python3 tools/webui_build.py /tmp/webui --plain).
DATA = os.environ.get("MOCK_DATA") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")

# Sample race files on the "SD card": the newest with the #FPVC5 line,
# race_001 in the old format (no date, no rules).
def _race_csv(no, pilots, laps, meta=True, rank=0, holeshot=True):
    import random
    rnd = random.Random(no)
    out = "\ufeff"
    if meta:
        out += (f"#FPVC5,v=1,start=2026-11-{1 + no:02d}T14:{10 + no:02d}:05+09:00,mode="
                f"{'holeshot' if holeshot else 'immediate'},laps={laps if rank != 2 else 0},rank={rank},"
                f"limit_s={120 if rank == 2 else 0},lastlap=1,elapsed_ms=60000,event=サンプル大会\n")
    out += "Slot,Name,FreqMHz,Lap,LapTime_ms,PeakRSSI,Timestamp_ms\n"
    ts = 0
    for slot, (name, base) in enumerate(pilots):
        n = laps - (1 if slot == len(pilots) - 1 else 0)
        rows = [(0, 1800 + slot * 250)] if holeshot else []
        rows += [(i + 1, int(base - no * 120 + rnd.uniform(-600, 900))) for i in range(n)]
        for lap, ms in rows:
            ts += ms
            out += f"{slot},{name},{5658 + slot * 37},{lap},{ms},{rnd.randint(500, 800)},{ts}\n"
    return out.encode()


_PILOTS = [("たろう", 19200), ("はなこ", 19600), ("じろう", 20100), ("さくら", 20800)]
SD_FILES = {"pilots.csv": ("\ufeffname,yomi,freq\n".encode(), 0)}
SD_FILES["race_001.csv"] = (_race_csv(1, _PILOTS[:3], 3, meta=False), 0)
for _no in range(2, 15):
    SD_FILES[f"race_{_no:03d}_202611{1 + _no:02d}_14{10 + _no:02d}.csv"] = (_race_csv(_no, _PILOTS, 3 if _no % 4 else 5, rank=2 if _no % 5 == 0 else 0),
                                       1793000000 + _no * 900)

# Six pilots: one with a single lap, one with only the holeshot.
SD_FILES["race_015_20261116_1500.csv"] = ((
    "\ufeff#FPVC5,v=1,start=2026-11-16T15:00:05+09:00,mode=holeshot,laps=3,rank=0,limit_s=0,lastlap=1,"
    "elapsed_ms=60000,event=サンプル大会\nSlot,Name,FreqMHz,Lap,LapTime_ms,PeakRSSI,Timestamp_ms\n"
    + "".join(f"{s},{n},{5658 + s * 37},{lap},{ms},700,0\n"
              for s, (n, laps) in enumerate([("たろう", [17800, 18100, 17600]), ("はなこ", [18300, 18000, 18400]),
                                             ("じろう", [19000, 18700, 18900]), ("さくら", [19500, 19800, 19200]),
                                             ("けんた", [21000]), ("ゆき", [])])
              for lap, ms in [(0, 2000 + s * 100)] + list(enumerate(laps, 1)))).encode(), 1793020000)


# Like a field test: two pilots recorded the same passes (one quad).
SD_FILES["race_016_20261116_1639.csv"] = ((
    "\ufeff#FPVC5,v=1,start=2026-11-16T16:39:05+09:00,mode=holeshot,laps=0,rank=1,limit_s=0,lastlap=1,"
    "elapsed_ms=60000,event=\nSlot,Name,FreqMHz,Lap,LapTime_ms,PeakRSSI,Timestamp_ms\n"
    + "".join(f"{s},{n},{5658 + s * 37},{lap},{ms},700,0\n"
              for s, (n, laps) in enumerate([("そうた", [11600, 18100, 8420]), ("みお", []),
                                             ("れん", [13300, 11000, 9500]), ("ひな", [13300, 11000, 9500, 8900])])
              for lap, ms in [(0, 2000)] + list(enumerate(laps, 1)))).encode(), 1793030000)
START = time.monotonic()
# The Sense board's microphone: settings, and a loud sound faked with
# GET /mock/loud?ms=600&lvl=92 (for the start / false start).
MIC = {"start": False, "falseStart": False, "startCount": 2, "startNow": False, "clapClear": False, "startLvl": 80, "fsLvl": 80,
       "startHoldMs": 100, "fsHoldMs": 100}
MIC_LOUD = {"until": 0.0, "lvl": 0}
MIC_PRESENT = os.environ.get("MOCK_NO_MIC") != "1"   # MOCK_NO_MIC=1: a plain XIAO, no Sense board
BOOT_ID = random.randint(1, 2**31)
state = {
    # A new timer's roster (src/nvs_store.cpp seedDefaultPilots)
    "pilots": [{"name": n, "yomi": y, "freq": f, "bind": "", "osd": False, "enter": 300, "exit": 280}
               for n, y, f in (("R2", "あーるつー", 5695), ("R3", "あーるすりー", 5732),
                               ("R4", "あーるふぉー", 5769), ("R5", "あーるふぁいぶ", 5806))],
    "active": [0, 1, 2, 3, -1, -1, -1, -1],
    "settings": {"lapMode": 0, "cooldownMs": 3000, "sdLogMode": 0, "totalLaps": 0, "gain": 15,
                 "rankMode": 0, "timeLimitSec": 120, "countLastLap": True, "startDelayOn": False, "startDelaySec": 10,
                 "assignMode": 0, "vtxAuto": True, "recMin": 30, "recMinNow": 30, "recShort": False},
    "elrs": {
        "enabled": False, "transport": 1, "host": "auto", "port": 8080, "rdBind": "", "rdSwitch": 0, "eventName": "",
        "showRaceClock": True, "showBestLap": True, "positionMode": True, "showTotalTime": False,
        "resultsMode": True, "stageMsg": "w ARM NOW x", "startMsg": "w   GO!   x",
        "pilotDoneMsg": "w FINISHED! x", "raceStopMsg": "w  LAND NOW!  x", "startUptime": 5,
        "finishUptime": 100, "resultsUptime": 50, "announceUptime": 50,
        "pos": {"eventName": "0,-1", "announcement": "3,-1", "status": "5,-1", "currentLap": "1,-1",
                "lapResults": "8,-1", "bestLap": "12,0", "totalTime": "3,-1", "results": "10,-1",
                "raceClock": "2,-1"},
    },
    "net": {"mode": 0, "apSsid": "FPV-C5-LT", "apPass": "fpv-c5-lt", "apChannel": 6, "staSsid": "",
            "nets": [{"ssid": "", "passSet": False} for _ in range(5)], "staSel": 0, "staAuto": False,
            "fallbackSec": 30, "raceHoldSec": 60, "modeSw": False,
            "ipFixed": False, "ip": "", "mask": "", "gw": "", "dns": "",
            "status": {"ap": True, "connected": False, "fallback": False, "ip": "20.0.0.1", "rssi": 0,
                       "reason": 0, "retrying": False}},
    "password": "admin",
    "posts": [],   # every POST, for tests
    "race": {"running": False, "paused": False, "t0": 0.0, "elapsed": 0.0, "laps": [], "epoch": 0},
}

ws_clients = []
ws_lock = threading.Lock()
# As the firmware (ws_handler.cpp): browsers are viewers until their hello
# carries an admin token; admins get rssi_all; the oldest viewers over the
# limit are closed with code 4001; admin logins are limited.
ws_role = {}        # wfile -> {"since": s, "admin": bool}
sessions = {}       # token -> last seen (s)
SESSION_GRACE = 60.0   # "holdSec" in CONN
# The timer's WiFi in the 1 Hz status: MOCK_WIFI=host shows the access point;
# otherwise a client-mode signal wandering from strong to weak.
def mock_vbat():   # a 2S-ish battery slowly running down, through the divider
    return round((7.4 - (time.monotonic() - START) / 600) * NOTIFY["vbatRatio"] / 2.0, 2)


def mock_wifi(n):
    if os.environ.get("MOCK_WIFI") == "host":
        return {"ap": True, "n": 3}
    return {"rssi": -50 - (n // 10) % 30, "ssid": "home-wifi", "ch": 6}


CONN = {"adminMax": 2, "viewHost": 3, "viewClient": 6, "holdSec": 60}
CONN_LIMITS = {"adminLimit": 4, "viewHostLimit": 8, "viewClientLimit": 8, "hostTotal": 9}


def live_sessions():
    now = time.monotonic()
    held = {r.get("token") for r in ws_role.values() if r.get("admin")}
    return [t for t, seen in sessions.items() if t in held or now - seen < CONN["holdSec"]]


def ws_close(wfile, code):
    try:
        wfile.write(bytes([0x88, 2]) + code.to_bytes(2, "big"))
        wfile.flush()
    except OSError:
        pass


def enforce_viewers():
    now = time.monotonic()
    with ws_lock:
        viewers = sorted((r["since"], w) for w, r in ws_role.items()
                         if not r.get("admin") and now - r["since"] >= 3 and w in ws_clients)
        extra = len(viewers) - CONN["viewHost"]
        for _, w in viewers[:max(0, extra)]:
            ws_close(w, 4001)
            ws_clients.remove(w)


# The timer's clock is millis(): it starts again from 0 when the timer
# restarts. So does this mock's (time.monotonic from this process's start).
_mono, _BOOT = time.monotonic, time.monotonic()
time.monotonic = lambda: _mono() - _BOOT + 1.0


def now_ms():
    return int(time.monotonic() * 1000)


def ws_frame(text):
    b = text.encode()
    n = len(b)
    if n < 126:
        head = bytes([0x81, n])
    elif n < 65536:
        head = bytes([0x81, 126]) + n.to_bytes(2, "big")
    else:
        head = bytes([0x81, 127]) + n.to_bytes(8, "big")
    return head + b


def ws_send(wfile, obj):
    try:
        wfile.write(ws_frame(json.dumps(obj)))
        wfile.flush()
        return True
    except OSError:
        return False


def broadcast(obj, admins_only=False):
    with ws_lock:
        for w in list(ws_clients):
            if admins_only and not ws_role.get(w, {}).get("admin"):
                continue
            if not ws_send(w, obj):
                ws_clients.remove(w)


def race_elapsed():
    r = state["race"]
    return r["elapsed"] + (time.monotonic() - r["t0"] if r["running"] else 0.0)


def init_msg():
    r = state["race"]
    counts = [0] * 8
    for l in r["laps"]:
        counts[l["slot"]] += 1
    pilots = []
    for o in active_json():
        o = dict(o, lapCount=counts[o["slot"]], bestLap=0, rssi=0, crossing=False)
        pilots.append(o)
    return dict(state["settings"], type="init", raceRunning=r["running"], racePaused=r["paused"],
                boot=BOOT_ID, raceElapsedMs=int(race_elapsed() * 1000), raceStartMs=int((time.monotonic() - race_elapsed()) * 1000),
                now=now_ms(), sdPresent=True, rr=roster_rev(), tourRev=TOUR_REV[0], pilots=pilots)


SAMPLE = [  # name, yomi, freq, holeshot ms, lap times ms
    ("Yana", "やな", 5658, 2100, [21340, 20480, 19870, 20110]),
    ("Taro", "たろう", 5695, 2350, [22150, 21020, 21460, 20890]),
    ("Hana", "はな", 5732, 2600, [23010, 22340, 21980]),
    ("Ken", "けん", 5769, 2450, [21870, 22760, 21550, 21330]),
    ("Mio", "みお", 5806, 2900, [24120, 23380, 22910]),
    ("Sora", "そら", 5843, 3100, [25410, 24020]),
]


def seed():
    """Sample pilots on Ch1-6 and a stopped race with their laps."""
    state["pilots"] = [{"name": n, "yomi": y, "freq": f, "bind": "", "osd": True, "enter": 300, "exit": 280}
                       for n, y, f, _, _ in SAMPLE]
    state["active"] = list(range(len(SAMPLE))) + [-1] * (8 - len(SAMPLE))
    state["elrs"]["enabled"] = True
    t0 = now_ms() - 100000
    laps = []
    for slot, (_, _, _, hs, times) in enumerate(SAMPLE):
        ts = t0 + hs
        laps.append({"slot": slot, "lapTime": hs, "ts": ts})
        for t in times:
            ts += t
            laps.append({"slot": slot, "lapTime": t, "ts": ts})
    laps.sort(key=lambda l: l["ts"])
    # The receiver "missed" Taro's 3rd pass (its peak stayed under Enter):
    # one long lap in the list, the peak in the RSSI record (GET /api/race/rssi).
    mine = [l for l in laps if l["slot"] == 0]
    missed = sum(l["lapTime"] for l in mine[:3])
    mine[3]["lapTime"] += mine[2]["lapTime"]
    laps.remove(mine[2])
    r = state["race"]
    r.update(running=False, paused=True, t0=time.monotonic() - 96.4, elapsed=96.4, laps=laps, epoch=r["epoch"] + 1,
             missed={0: [missed]})
    broadcast(active_msg())


# Pilots' radios (the ESP-NOW bridge's link and VTX reports), by bind phrase
# (as the timer, by UID). Faked with
#   GET /mock/link?id=N&lq=90        pilot N's radio (lq=0: radio on, aircraft
#                                    off; off=1: radio off; vtx=MHz: its VTX)
#   GET /mock/radio?phrase=X&lq=90   any radio, e.g. one not on the roster
# The same rules as lib/timer_core/auto_assign.h, in seconds.
RADIOS = {}   # phrase -> {"lq", "seen", "up", "lastUp", "reporting", "vtx", "heard"}
WAITS = {}    # pilot id -> wait reason (last auto_assign)
LINK_SEEN, LINK_JOIN, LINK_LEAVE, CAND_KEEP = 3.0, 2.0, 10.0, 60.0


def phrase_of(p):
    return p.get("uidPhrase") or p.get("bind") or p["name"]


# The bridge: GET /mock/bridge?watch=0 as if it were unplugged (no ESP-NOW).
BRIDGE = {"watch": True}


def link_watch():
    return bool(state["elrs"]["enabled"] and BRIDGE["watch"])


def uid_tag(phrase):
    h = hashlib.md5(('-DMY_BINDING_PHRASE="%s"' % phrase).encode()).digest()
    return "%02x%02x%02x" % (h[0] & 0xFE, h[1], h[2])


def uid_text(phrase):   # the six UID bytes as ELRS shows them
    h = hashlib.md5(('-DMY_BINDING_PHRASE="%s"' % phrase).encode()).digest()
    return ",".join(str(b) for b in (h[0] & 0xFE, h[1], h[2], h[3], h[4], h[5]))


def rssi_record(slot):
    """The race's RSSI record of a slot, as the timer keeps it (40 ms steps):
    noise, a peak at every pass counted and at the missed ones. Fixed per
    race (the peaks of the passes as first counted), so counting again
    doesn't move them."""
    r = state["race"]
    race_ms = int(race_elapsed() * 1000) if (r["laps"] or r["running"]) else 0
    last = r.get("last")
    if not race_ms and last:   # cleared: the record is still the last race's
        race_ms = int(last["elapsed"] * 1000)
    n = race_ms // 40 + 1 if race_ms else 0
    rnd = random.Random(slot)
    vals = [110 + rnd.randint(0, 25) for _ in range(n)]
    peaks = r.setdefault("peaks", {})
    if slot not in peaks:
        t, pk = 0, []
        for l in (r["laps"] or (last or {}).get("laps", [])):
            if l["slot"] == slot:
                t += l["lapTime"]
                pk.append((t, 480 + rnd.randint(0, 80)))
        pk += [(m, 295) for m in r.get("missed", {}).get(slot, [])]
        peaks[slot] = pk
    for (pt, h) in peaks[slot]:
        for k in range(max(0, (pt - 600) // 40), min(n, (pt + 600) // 40)):
            x = (k * 40 + 20 - pt) / 250.0
            vals[k] = max(vals[k], int(110 + (h - 110) * __import__("math").exp(-x * x)))
    return race_ms, vals


def radio(phrase):
    return RADIOS.setdefault(phrase, {"lq": 0, "seen": 0, "up": 0, "lastUp": 0, "reporting": None, "vtx": 0, "heard": 0})


def link_report(phrase, lq):
    t = time.monotonic()
    l = radio(phrase)
    if l["seen"] and t - l["seen"] > LINK_SEEN:
        l["up"] = 0
    l["seen"], l["lq"], l["heard"] = t, lq, t
    if lq:
        l["up"] = l["up"] or t
        l["lastUp"] = t
    else:
        l["up"] = 0


def link_on(l, t):
    return bool(l["seen"] and l["lq"] and t - l["seen"] <= LINK_SEEN)


def pilot_radio(pid):
    return RADIOS.get(phrase_of(state["pilots"][pid])) if 0 <= pid < len(state["pilots"]) else None


def links_json():
    t = time.monotonic()
    out = []
    for pid in range(len(state["pilots"])):
        l = pilot_radio(pid)
        if not l or not l["heard"]:
            continue
        o = {"id": pid, "lq": l["lq"] if link_on(l, t) else 0, "on": link_on(l, t)}
        if WAITS.get(pid):
            o["wait"] = WAITS[pid]
        if l["vtx"]:
            o["vtx"] = l["vtx"]
        out.append(o)
    return out


def cand_json():
    t = time.monotonic()
    known = {phrase_of(p) for p in state["pilots"]} | {state["elrs"]["rdBind"]}
    rows = []
    for ph, l in RADIOS.items():
        if ph in known or not l["heard"] or t - l["heard"] > CAND_KEEP:
            continue
        on = link_on(l, t)
        o = {"tag": uid_tag(ph), "on": on, "lq": l["lq"] if on else 0, "age": int(t - l["heard"])}
        if l["vtx"]:
            o["vtx"] = l["vtx"]
        rows.append(o)
    rows.sort(key=lambda o: not o["on"])
    return rows[:8]


def apply_radio_vtx():
    """vtxAuto: a registered pilot's radio sent its VTX: take it (between races)."""
    r = state["race"]
    if not state["settings"].get("vtxAuto", True) or not link_watch() or r["running"] or r["paused"] or r["laps"] or r.get("seq"):
        return
    pilots = state["pilots"]
    changed = []
    for ph, l in RADIOS.items():
        if not l.get("vtxNew"):
            continue
        l["vtxNew"] = False
        who = [i for i, p in enumerate(pilots) if phrase_of(p) == ph]
        if len(who) != 1 or not 5180 <= l["vtx"] <= 5917 or pilots[who[0]].get("freq") == l["vtx"]:
            continue
        if any(a >= 0 and a != who[0] and pilots[a].get("freq") == l["vtx"] for a in state["active"]):
            continue   # another pilot on a channel uses it: left to the tap
        pilots[who[0]]["freq"] = l["vtx"]
        changed.append(who[0])
    if changed:
        broadcast(active_msg())
        for i in changed:
            broadcast({"type": "vtx_auto", "id": i, "freq": pilots[i]["freq"]})


OWNER = {}   # auto in races: slot -> pilot whose slot it is in this race (laps stay with it)


NOTIFY = {"buzzer": True, "led": True, "evBuz": 63, "evLed": 63, "vbatOn": True, "vbatRatio": 2.0, "vbatAlarm": 3.5}
TOUR = {}   # the tournament the web UI keeps on the timer
TOUR_REV = [1]   # its number, up with every save (tourstore::rev())
TOUR_LAST = [0, 0, 0]   # the last save: page, version it was made from, version it became
MAX_LAPS = int(os.environ.get("MOCK_MAX_LAPS", "4000"))
FAIL, STATS = {}, {}   # /mock/fail, /mock/stats


def roster_rev():   # as ws_handler.cpp rosterRev(): changes with the roster
    return int(hashlib.md5(json.dumps(state["pilots"], sort_keys=True).encode()).hexdigest()[:8], 16)


def active_msg():
    return {"type": "active_update", "rr": roster_rev(), "pilots": active_json()}

EDGES = {}  # per slot: gate enter / exit counters (rssi_all "en" / "ex")
SYS = {"crashes": 1}   # 0 after "clear" on the settings tab
FW = {"state": "idle", "latest": "", "phase": 0, "pct": 0, "error": "", "uploads": []}


def fw_status():
    return {"version": os.environ.get("MOCK_FW_VERSION", "v2.2.0"), "build": os.environ.get("MOCK_FW_BUILD", "9a84395"),
            "latest": FW["latest"], "state": FW["state"], "phase": FW["phase"], "pct": FW["pct"],
            "error": FW["error"], "online": True, "race": race_busy()}


def race_busy():
    r = state["race"]
    return bool(r["running"] or r["paused"] or r["laps"] or r.get("seq"))


def auto_assign():
    t = time.monotonic()
    apply_radio_vtx()
    for ph, l in RADIOS.items():
        if l.get("reporting") is not None:
            link_report(ph, l["reporting"])
    WAITS.clear()
    r = state["race"]
    mode = state["settings"].get("assignMode", 0)
    busy = race_busy()
    act, pilots = state["active"], state["pilots"]
    if not busy:
        OWNER.clear()
    else:
        for s, pid in enumerate(act):
            if pid >= 0 and s not in OWNER:
                OWNER[s] = pid
    joined, left = [], []
    if mode and link_watch() and (not busy or mode == 2):
        for s, pid in enumerate(act):
            l = pilot_radio(pid)
            if pid >= 0 and l and l["lastUp"] and not link_on(l, t) and t - l["lastUp"] >= LINK_LEAVE:
                act[s] = -1
                left.append(pid)
        lapped = {lp["slot"] for lp in r["laps"]}
        ready = []
        for pid in range(len(pilots)):
            l = pilot_radio(pid)
            if l and link_on(l, t) and l["up"] and t - l["up"] >= LINK_JOIN and pid not in act:
                ready.append((l["up"], pid))
        for _, pid in sorted(ready):
            p = pilots[pid]
            same = [q for q in pilots if q is not p and phrase_of(q) == phrase_of(p)]
            own = [s for s, a in enumerate(act) if a < 0 and busy and OWNER.get(s) == pid]
            free = [s for s, a in enumerate(act) if a < 0 and (not busy or (s not in OWNER and s not in lapped))]
            slot = (own or free or [None])[0]
            if same:
                WAITS[pid] = 4
            elif not p.get("freq"):
                WAITS[pid] = 1
            elif any(a >= 0 and pilots[a].get("freq") == p["freq"] for a in act):
                WAITS[pid] = 2
            elif slot is None:
                WAITS[pid] = 3
            else:
                act[slot] = pid
                if busy:
                    OWNER[slot] = pid
                joined.append(pid)
    if joined or left:
        broadcast(active_msg())
        broadcast({"type": "auto_assign", "joined": joined, "left": left, "race": busy})


def slot_of(pid):
    return state["active"].index(pid) if pid in state["active"] else -1


def active_json():
    out = []
    for s, ri in enumerate(state["active"]):
        p = state["pilots"][ri] if 0 <= ri < len(state["pilots"]) else None
        o = {"slot": s, "rosterIdx": ri, "name": p["name"] if p else "---", "yomi": p["yomi"] if p else "",
             "freq": p["freq"] if p else 0}
        if not p and any(lp["slot"] == s for lp in state["race"]["laps"]):   # left during the race
            o["gone"] = True
            ow = OWNER.get(s, -1)
            if 0 <= ow < len(state["pilots"]):
                o["name"] = state["pilots"][ow]["name"]
        if p:
            o.update(enter=p["enter"], exit=p["exit"])
        out.append(o)
    return out


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=DATA, **kw)

    def log_message(self, *_):
        pass

    def reply(self, obj, code=200, headers=None):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def fail(self, p):
        STATS[p] = STATS.get(p, 0) + 1
        f = FAIL.get(p)
        if not f or f[0] <= 0:
            return False
        f[0] -= 1
        if f[1] == "hang":
            time.sleep(60)
        else:
            self.reply({"ok": False, "reason": "mock"}, 503 if f[1] == "503" else 500)
        return True

    def do_GET(self):
        u = urlparse(self.path)
        p = u.path
        if p == "/ws":
            return self.websocket()
        if p == "/mock/lap":
            slot = int(parse_qs(u.query).get("slot", ["0"])[0])
            r = state["race"]
            mine = [l for l in r["laps"] if l["slot"] == slot]
            ts = now_ms()
            lap_ms = ts - (mine[-1]["ts"] if mine else int(r["t0"] * 1000))
            if len(r["laps"]) < MAX_LAPS:
                r["laps"].append({"slot": slot, "lapTime": lap_ms, "ts": ts})
            broadcast({"type": "lap", "pilot": slot, "lapTime": lap_ms, "lapCount": len(mine) + 1, "ts": ts})
            return self.reply({"ok": True})
        if p == "/mock/laps":
            q = parse_qs(u.query)
            r, k = state["race"], int(q.get("slots", ["4"])[0])
            for i in range(int(q.get("n", ["100"])[0])):
                ts = int(r["t0"] * 1000) + (len(r["laps"]) + 1) * 10
                r["laps"].append({"slot": i % k, "lapTime": 20000 + (i * 37) % 3000, "ts": ts})
            return self.reply({"laps": len(r["laps"])})
        if p == "/mock/fail":
            q = parse_qs(u.query)
            FAIL[q["path"][0]] = [int(q.get("n", ["1"])[0]), q.get("mode", ["500"])[0]]
            return self.reply({"ok": True})
        if p == "/mock/stats":
            return self.reply(dict(STATS))
        if self.fail(p):
            return None
        if p == "/mock/fallback":   # client mode failed: ?reason=201&retrying=1
            q = parse_qs(u.query)
            state["net"]["status"].update(fallback=True, reason=int(q.get("reason", ["201"])[0]),
                                          retrying=q.get("retrying", ["1"])[0] == "1")
            return self.reply({"ok": True})
        if p in ("/mock/link", "/mock/radio"):
            q = parse_qs(u.query)
            if p == "/mock/link":
                ph = phrase_of(state["pilots"][int(q.get("id", ["0"])[0])])
            else:
                ph = q.get("phrase", ["?"])[0]
            l = radio(ph)
            if "vtx" in q:
                l["vtx"], l["heard"], l["vtxNew"] = int(q["vtx"][0]), time.monotonic(), True
            if "lq" in q or "off" in q:
                lq = None if q.get("off", ["0"])[0] == "1" else int(q.get("lq", ["90"])[0])
                if lq is not None:
                    link_report(ph, lq)
                l["reporting"] = lq
            return self.reply({"ok": True})
        if p == "/mock/bridge":
            BRIDGE["watch"] = parse_qs(u.query).get("watch", ["1"])[0] == "1"
            return self.reply({"ok": True})
        if p == "/api/race/rssi":   # the race's RSSI record: passes (and missed ones) as peaks
            slot = int(parse_qs(u.query).get("slot", ["0"])[0])
            race_ms, vals = rssi_record(slot)
            frm = min(int(parse_qs(u.query).get("from", ["0"])[0]), len(vals))
            body = b"".join(v.to_bytes(2, "little") for v in vals[frm:])
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Rec-Ms", "40")
            self.send_header("X-Race-Ms", str(race_ms))
            self.send_header("X-From", str(frm))
            self.end_headers()
            return self.wfile.write(body)
        if p == "/api/race/last":
            slot = int(parse_qs(u.query).get("slot", ["0"])[0])
            last = state["race"].get("last")
            if not last:
                return self.reply({"ok": False})
            return self.reply({"ok": True, "file": last["file"], "mode": "immediate" if state["settings"].get("lapMode") == 1 else "holeshot",
                               "laps": [l["lapTime"] for l in last["laps"] if l["slot"] == slot]})
        if p == "/api/bind_uid":
            return self.reply({"tag": uid_tag(parse_qs(u.query).get("p", [""])[0])})
        if p == "/mock/seed":
            seed()
            RADIOS.clear()
            state["settings"].update(assignMode=0, vtxAuto=True)
            BRIDGE["watch"] = True
            OWNER.clear()
            with ws_lock:
                sessions.clear()   # a fresh test: no admins left over from the last one
            return self.reply({"ok": True})
        if p == "/mock/loud":
            q = parse_qs(u.query)
            MIC_LOUD.update(until=time.monotonic() + int(q.get("ms", ["600"])[0]) / 1000,
                            lvl=int(q.get("lvl", ["92"])[0]))
            return self.reply({"ok": True})
        if p == "/mock/clap":   # n claps 0.3 s apart, then what the timer does with them
            n = int(parse_qs(u.query).get("n", ["2"])[0])
            def claps():
                for _ in range(n):
                    MIC_LOUD.update(until=time.monotonic() + 0.12, lvl=90)
                    time.sleep(0.3)
                time.sleep(0.9)
                r = state["race"]
                idle = not r["running"] and not r["paused"] and not r.get("seq")
                stopped = not r["running"] and not r.get("seq") and (r["paused"] or bool(r["laps"]))
                if n >= MIC["startCount"] and MIC["start"] and MIC["startNow"] and idle:
                    broadcast({"type": "mic_cmd", "cmd": "start_now"})
                    r.update(running=True, paused=False, t0=time.monotonic() - 1.2, elapsed=0.0, laps=[], epoch=r["epoch"] + 1)
                    broadcast({"type": "race_start", "ts": int(r["t0"] * 1000)})
                elif n == MIC["startCount"] and MIC["start"] and idle:
                    broadcast({"type": "mic_cmd", "cmd": "start"})
                    __import__("urllib.request").request.urlopen(f"http://127.0.0.1:{PORT}/api/race/start", data=b"")
                elif n == 3 and MIC["clapClear"] and stopped:
                    broadcast({"type": "mic_cmd", "cmd": "clear"})
                    r.update(running=False, paused=False, elapsed=0.0, laps=[], epoch=r["epoch"] + 1)
                    broadcast({"type": "race_clear"})
            threading.Thread(target=claps, daemon=True).start()
            return self.reply({"ok": True})
        if p == "/api/mic":
            return self.reply({**MIC, "ok": MIC_PRESENT})
        if p == "/api/laps":
            laps = state["race"]["laps"]
            if "c" in parse_qs(u.query):
                return self.reply({"n": len(laps), "laps": [[l["slot"], l["lapTime"], l["ts"]] for l in laps]})
            return self.reply(laps)
        if not p.startswith("/api/"):
            return super().do_GET()
        if p == "/api/pilots":   # the radio's phrase behind a UID registration stays here
            return self.reply([{**{k: v for k, v in x.items() if k not in ("uidPhrase", "uidTag") and v is not None},
                                "id": i, "activeSlot": slot_of(i)} for i, x in enumerate(state["pilots"])])
        if p == "/api/active":
            return self.reply(active_json())
        if p == "/api/settings":
            return self.reply(state["settings"])
        if p == "/api/elrs":
            return self.reply(state["elrs"])
        if p == "/api/net":   # MOCK_SW=on / off: the mode switch as read at start-up
            sw = os.environ.get("MOCK_SW")
            return self.reply({**state["net"], **({"swClosed": sw == "on"} if state["net"].get("modeSw") and sw else {})})
        if p == "/api/conn":
            with ws_lock:
                admins = sum(1 for w, r in ws_role.items() if r.get("admin"))
                viewers = sum(1 for w, r in ws_role.items() if not r.get("admin"))
                logins = len(live_sessions())
            return self.reply({**CONN, **CONN_LIMITS, "ap": True, "admins": admins, "logins": logins,
                               "viewers": viewers, "viewerLimit": CONN["viewHost"]})
        if p == "/api/update":
            return self.reply(fw_status())
        if p == "/api/tour":
            return self.reply(TOUR, headers={"X-Rev": str(TOUR_REV[0])})
        if p == "/api/notify":
            return self.reply({**NOTIFY, **({"vbat": mock_vbat()} if NOTIFY["vbatOn"] else {})})
        if p == "/api/sys":
            return self.reply({"uptime": int(time.monotonic()), "reason": "restart", "boots": 12,
                               **({"crashes": 1, "lastCrash": "panic", "lastCrashAgo": 3} if SYS["crashes"]
                                  else {"crashes": 0}), "heap": 182000,
                               "heapMin": 151000, "heapMax": 110000, "psram": 0,
                               "build": os.environ.get("MOCK_FW_BUILD", "9a84395")})
        if p == "/api/sd/status":
            return self.reply({"present": True})
        if p == "/api/sd/files":
            return self.reply([{"name": n, "size": len(b), **({"t": t} if t else {})}
                               for n, (b, t) in SD_FILES.items()])
        if p == "/api/sd/file":
            q = parse_qs(u.query)
            path = q.get("path", [""])[0]
            base = path.rsplit("/", 1)[-1].lower()
            if ((base.startswith("settings") and base.endswith(".json")) or (base.startswith("qr_") and base.endswith(".png"))) \
                    and q.get("token", [""])[0] not in live_sessions():
                return self.reply({"error": "login"}, 403)
            if path.lstrip("/") not in SD_FILES:
                return self.reply({"error": "not found"}, 404)
            time.sleep(0.15)   # a real card over SPI is not instant
            body = SD_FILES[path.lstrip("/")][0]
            self.send_response(200)
            self.send_header("Content-Type", "image/png" if base.endswith(".png") else
                             "application/json" if base.endswith(".json") else "text/csv; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return self.reply({"error": "not found"}, 404)

    def websocket(self):
        key = self.headers.get("Sec-WebSocket-Key", "")
        self.protocol_version = "HTTP/1.1"   # a 101 must be HTTP/1.1
        acc = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", acc.decode())
        self.end_headers()
        self.wfile.flush()
        with ws_lock:
            ws_send(self.wfile, init_msg())
            ws_clients.append(self.wfile)
            ws_role[self.wfile] = {"since": time.monotonic(), "admin": False}
        try:
            while True:   # client frames (masked): hello, or close
                h = self.rfile.read(2)
                if len(h) < 2:
                    break
                op, n = h[0] & 0x0F, h[1] & 0x7F
                if n == 126:
                    n = int.from_bytes(self.rfile.read(2), "big")
                elif n == 127:
                    n = int.from_bytes(self.rfile.read(8), "big")
                mask = self.rfile.read(4) if h[1] & 0x80 else b"\0\0\0\0"
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(self.rfile.read(n)))
                if op == 8:
                    break
                if op == 1:
                    msg = json.loads(data or b"{}")
                    if msg.get("type") == "hello":
                        tok = msg.get("token", "")
                        admin = tok in live_sessions()
                        with ws_lock:
                            ws_role[self.wfile].update(admin=admin, token=tok)
                            if admin:
                                sessions[tok] = time.monotonic()
                                state["clock"] = [msg.get("epoch"), msg.get("tz")]
                            ws_send(self.wfile, {"type": "hello", "admin": admin})
        except OSError:
            pass
        with ws_lock:
            r = ws_role.pop(self.wfile, {})
            if r.get("admin"):
                sessions[r["token"]] = time.monotonic()
            if self.wfile in ws_clients:
                ws_clients.remove(self.wfile)
        self.close_connection = True

    def do_POST(self):
        p = urlparse(self.path).path
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        if self.fail(p):
            return None
        if p.startswith("/api/update/"):   # the timer's own firmware update (src/fw_update.cpp)
            q = parse_qs(urlparse(self.path).query)
            if q.get("token", [""])[0] not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            if race_busy():
                return self.reply({"ok": False, "reason": "race"}, 409)
            if p == "/api/update/check":
                FW.update(state="checking")
                threading.Timer(1.5, lambda: FW.update(state="checked", latest=os.environ.get("MOCK_FW_LATEST", "v2.2.1"))).start()
                return self.reply({"ok": True})
            if p == "/api/update/online":
                if "tag" in q:   # a chosen release (an older one too)
                    if not re.fullmatch(r"v\d+\.\d+\.\d+", q["tag"][0]):
                        return self.reply({"ok": False, "reason": "tag"}, 400)
                    FW.update(latest=q["tag"][0])
                if not FW["latest"]:
                    return self.reply({"ok": False, "reason": "nocheck"}, 409)
                def run():
                    for ph in (1, 2):
                        for pc in range(0, 101, 25):
                            FW.update(state="updating", phase=ph, pct=pc)
                            time.sleep(0.4)
                    FW.update(state="done")
                threading.Thread(target=run, daemon=True).start()
                return self.reply({"ok": True})
            if p == "/api/update/upload":
                part = q.get("part", [""])[0]
                if part not in ("fw", "fs"):
                    return self.reply({"ok": False, "reason": "part"}, 400)
                if part == "fw" and raw[:1] != b"\xe9":
                    return self.reply({"ok": False, "reason": "notfirmware"}, 400)
                FW["uploads"].append([part, len(raw), q.get("restart", ["0"])[0]])
                return self.reply({"ok": True})
        if p == "/api/sd/upload":   # a QR image (PNG body)
            q = parse_qs(urlparse(self.path).query)
            path = q.get("path", [""])[0]
            if q.get("token", [""])[0] not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            big = path.startswith("/tour_") and path.endswith(".png")   # a tournament's picture: up to 1900 KB
            if not re.fullmatch(r"/(qr_[A-Za-z0-9_-]+\.png|tour_[A-Za-z0-9_-]+\.(csv|png))", path) or not raw or len(raw) > (1900 if big else 160) * 1024:
                return self.reply({"ok": False, "reason": "path" if raw else "size"}, 400)
            SD_FILES[path[1:]] = (raw, int(time.time()))
            state["posts"].append([p, {"path": path, "size": len(raw)}])
            return self.reply({"ok": True})
        d = json.loads(raw) if raw else {}
        state["posts"].append([p, d])
        if p == "/api/reload-all":
            if d.get("token", "") not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            broadcast({"type": "reload"})
            return self.reply({"ok": True})
        if p == "/api/sys/clear-crashes":
            if d.get("token", "") not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            SYS["crashes"] = 0
            return self.reply({"ok": True})
        if p == "/api/tour":   # ?token=, the body is the tournament (as src/http_routes.cpp)
            q = parse_qs(urlparse(self.path).query)
            if q.get("token", [""])[0] not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            by, base = (int(q.get(k, ["0"])[0]) for k in ("by", "base"))
            if base and base != TOUR_REV[0] and TOUR_LAST != [by, base, TOUR_REV[0]]:   # made from an older version
                return self.reply({"ok": False, "reason": "stale"}, 412)
            if not raw or len(raw) > 512 * 1024:
                return self.reply({"ok": False, "reason": "size"}, 413)
            TOUR.clear()
            TOUR.update(d or {})
            if TOUR:   # the timer copies it to the card a moment later (tourSdLoop)
                sd = q.get("sd", [""])[0]
                name = sd + ".json" if re.fullmatch(r"tourp_\d{1,16}", sd) else "tour_progress.json"
                SD_FILES[name] = (raw, int(time.time()))
            TOUR_REV[0] += 1
            TOUR_LAST[:] = [by, base, TOUR_REV[0]]
            broadcast({"type": "tour_changed", "rev": TOUR_REV[0], "by": by, **({"more": True} if "more" in q else {})})
            return self.reply({"ok": True, "rev": TOUR_REV[0]})
        if p == "/api/notify":
            if "cal" in d:
                NOTIFY["vbatRatio"] = round(NOTIFY["vbatRatio"] * float(d["cal"]) / mock_vbat(), 3)
            NOTIFY.update({k: d[k] for k in NOTIFY if k in d})
            return self.reply({"ok": True, **NOTIFY, **({"vbat": mock_vbat()} if NOTIFY["vbatOn"] else {})})
        if p == "/api/mic":
            MIC.update({k: d[k] for k in MIC if k in d})
            broadcast({"type": "config_changed", "what": "mic"})
            return self.reply({"ok": True})
        if p == "/api/sd/settings/backup":
            if d.get("token", "") not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            net = {k: v for k, v in state["net"].items() if k not in ("status", "nets", "staSsid")}
            net["nets"] = [{"ssid": n["ssid"], "pass": "router-pass" if n["passSet"] else "",
                            "passClear": not n["passSet"]} for n in state["net"]["nets"]]
            doc = {"kind": "fpv-c5-lt-settings", "ver": 1, "saved": int(time.time()),
                   "settings": state["settings"], "elrs": state["elrs"],
                   "conn": dict(CONN),
                   "net": net, "auth": {"password": state["password"]}}
            name = time.strftime("settings_%Y%m%d_%H%M.json")
            SD_FILES[name] = (json.dumps(doc, ensure_ascii=False, indent=2).encode(), int(time.time()))
            return self.reply({"ok": True, "file": name})
        if p == "/api/sd/settings/restore":
            if d.get("token", "") not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            if state["race"]["running"] or state["race"]["paused"]:
                return self.reply({"ok": False, "reason": "race"}, 409)
            name = d.get("path", "/settings.json").lstrip("/")
            if not re.fullmatch(r"settings(_\d{8}_\d{4})?\.json", name) or name not in SD_FILES:
                return self.reply({"ok": False, "reason": "nofile"}, 404)
            try:
                b = json.loads(SD_FILES[name][0])
                assert b.get("kind") == "fpv-c5-lt-settings"
            except Exception:
                return self.reply({"ok": False, "reason": "badfile"}, 422)
            state["settings"].update(b.get("settings", {}))
            broadcast(dict(state["settings"], type="settings"))
            state["elrs"].update(b.get("elrs", {}))
            broadcast({"type": "config_changed", "what": "elrs"})
            n = b.get("net", {})
            state["net"].update({k: v for k, v in n.items() if k in state["net"] and k != "status"})
            broadcast({"type": "config_changed", "what": "net"})
            CONN.update({k: v for k, v in b.get("conn", {}).items() if k in CONN})
            if b.get("auth", {}).get("password"):
                state["password"] = b["auth"]["password"]
            return self.reply({"ok": True, "net": True, "saved": b.get("saved")})
        if p == "/api/pilots":
            pid = d.get("id", -1)
            rec = {k: d.get(k) for k in ("name", "yomi", "freq", "bind", "osd")}
            rec["enter"] = d.get("enter", 300)
            rec["exit"] = d.get("exit", 280)
            if d.get("uidTag"):   # by a radio's UID (the mock keeps radios by phrase)
                ph = next((ph for ph in RADIOS if uid_tag(ph) == d["uidTag"]), None)
                if ph is None:
                    return self.reply({"ok": False, "reason": "radio"}, 409)
                rec.update(bind="", uidPhrase=ph, uidTag=d["uidTag"],
                           uid=",".join(str(int(d["uidTag"][k:k + 2], 16)) for k in (0, 2, 4)) + ",0,0,0")
            elif d.get("uid"):   # typed in the ELRS field with "UID" ticked
                nums = [x for x in d["uid"].replace(",", " ").replace(".", " ").split() if x]
                if len(nums) != 6 or not all(x.isdigit() and int(x) <= 255 for x in nums):
                    return self.reply({"ok": False, "error": "uid"}, 400)
                ph = next((ph for ph in RADIOS if uid_text(ph) == ",".join(nums)), None)
                rec.update(bind="", uid=",".join(nums), uidPhrase=ph, uidTag=None)
            elif d.get("bind") or d.get("uidClear"):
                rec.update(uidPhrase=None, uidTag=None, uid=None)
            if pid == -1:
                state["pilots"].append(rec)
                pid = len(state["pilots"]) - 1
            else:
                state["pilots"][pid].update(rec)
            broadcast(active_msg())
            return self.reply({"ok": True, "id": pid})
        if p == "/api/pilots/delete":
            rc = state["race"]
            if rc["running"] or rc["paused"] or rc["laps"]:   # as the firmware: not until cleared
                return self.reply({"ok": False, "reason": "race"}, 409)
            pid = d["id"]
            del state["pilots"][pid]
            state["active"] = [-1 if a == pid else (a - 1 if a > pid else a) for a in state["active"]]
            return self.reply({"ok": True})
        if p == "/api/active":
            state["active"] = list(d["slots"])[:8]
            broadcast(active_msg())
            return self.reply({"ok": True})
        if p == "/api/calib":
            state["pilots"][d["id"]].update(enter=d["enter"], exit=d["exit"])
            broadcast({"type": "calib", "id": d["id"], "enter": d["enter"], "exit": d["exit"]})
            return self.reply({"ok": True})
        if p == "/api/settings":
            state["settings"].update(d)
            if "recMin" in d:
                state["settings"]["recMinNow"] = d["recMin"]
            broadcast(dict(state["settings"], type="settings"))
            return self.reply({"ok": True})
        r = state["race"]
        # Start (web button or /api/mock/rd = the race director's switch): the
        # timer runs ready -> stage -> start, or resumes a stopped race.
        if p in ("/api/race/start", "/api/mock/rd"):
            if r["running"] or r.get("seq"):
                return self.reply({"ok": True})
            if r["paused"]:
                r.update(running=True, paused=False, t0=time.monotonic())
                broadcast({"type": "race_resume", "ts": int(r["t0"] * 1000 - r["elapsed"] * 1000)})
                return self.reply({"ok": True})
            token = object()
            r["seq"] = token
            def seq():
                wait = int(state["settings"].get("startDelaySec", 0)) if state["settings"].get("startDelayOn") else 0
                if wait > 0:
                    r["waitEnd"] = time.monotonic() + wait
                    broadcast({"type": "race_wait", "sec": wait, "now": now_ms()})
                    while time.monotonic() < r["waitEnd"]:
                        time.sleep(0.05)
                        if r.get("seq") is not token: r["waitEnd"] = 0; return
                    r["waitEnd"] = 0
                # As the firmware: race_ready, again 0.3 s later, and "ready" in
                # the 1 Hz status. MOCK_DROP_READY=1 loses both messages.
                r["readyEnd"] = time.monotonic() + 1.5
                drop = os.environ.get("MOCK_DROP_READY") == "1"
                if not drop: broadcast({"type": "race_ready"})
                time.sleep(0.3)
                if not drop: broadcast({"type": "race_ready"})
                time.sleep(1.2)
                r["readyEnd"] = 0
                if r.get("seq") is not token: return
                broadcast({"type": "race_stage"})
                r["phase"] = "countdown"
                time.sleep(3.3)
                r["phase"] = None
                if r.get("seq") is not token: return
                r["seq"] = None
                r.update(running=True, paused=False, t0=time.monotonic(), elapsed=0.0, laps=[], epoch=r["epoch"] + 1)
                r["last"] = None
                broadcast({"type": "race_start", "ts": int(r["t0"] * 1000)})
            threading.Thread(target=seq, daemon=True).start()
            return self.reply({"ok": True})
        if p == "/api/race/stop":
            if not r["running"] and not r.get("seq"):
                return self.reply({"ok": True})
            r["seq"] = None
            if r["running"]:
                r.update(running=False, paused=True, elapsed=race_elapsed())
            broadcast({"type": "race_stop", "elapsed": int(race_elapsed() * 1000)})
            return self.reply({"ok": True})
        if p == "/api/net":
            state["net"].update({k: d[k] for k in ("ipFixed", "ip", "mask", "gw", "dns") if k in d})
            state["net"].update(mode=d.get("mode", 0), apSsid=d.get("apSsid"), apPass=d.get("apPass"),
                                apChannel=d.get("apChannel", 6), staSel=d.get("staSel", 0),
                                staAuto=bool(d.get("staAuto")), fallbackSec=d.get("fallbackSec", 30),
                                raceHoldSec=d.get("raceHoldSec", 60), modeSw=bool(d.get("modeSw")))
            for i, n in enumerate(d.get("nets", [])[:5]):
                old = state["net"]["nets"][i]
                old["passSet"] = bool(n.get("ssid")) and (bool(n.get("pass")) or old["passSet"])
                old["ssid"] = n.get("ssid", "")
            sel = state["net"]["nets"][state["net"]["staSel"]]["ssid"]
            state["net"]["staSsid"] = sel
            return self.reply({"ok": True})
        if p == "/api/elrs":
            state["elrs"].update(d)
            broadcast({"type": "config_changed", "what": "elrs"})
            return self.reply({"ok": True})
        if p == "/api/auth/password":
            state["password"] = d.get("password", state["password"])
            return self.reply({"ok": True})
        if p == "/api/auth/login":
            if d.get("password") != state["password"]:
                return self.reply({"ok": False, "error": "bad password"}, 401)
            with ws_lock:
                if len(live_sessions()) >= CONN["adminMax"]:
                    return self.reply({"ok": False, "reason": "full", "max": CONN["adminMax"]}, 409)
                tok = "%016x" % random.getrandbits(64)
                sessions[tok] = time.monotonic()
            return self.reply({"ok": True, "token": tok})
        if p == "/api/auth/logout":
            with ws_lock:
                sessions.pop(d.get("token", ""), None)
                for w, r in ws_role.items():
                    if r.get("token") == d.get("token") and r.get("admin"):
                        r["admin"] = False
                        ws_send(w, {"type": "hello", "admin": False})
            return self.reply({"ok": True})
        if p == "/api/conn":
            for k in CONN:
                if k in d:
                    CONN[k] = int(d[k])
            CONN["viewHost"] = max(1, min(CONN["viewHost"], 9 - CONN["adminMax"], 8))
            return self.reply({"ok": True})
        if p == "/api/laps/delete":   # the timer's race::Core::deleteLap
            src = r["last"]["laps"] if d.get("last") and r.get("last") else r["laps"]
            mine = [l for l in src if l["slot"] == d.get("slot")]
            i = d.get("index", -1)
            if not 0 <= i < len(mine) or (d.get("lapTime") and mine[i]["lapTime"] != d["lapTime"]):
                return self.reply({"ok": False, "reason": "no such lap"}, 409)
            if i + 1 < len(mine):
                mine[i + 1]["lapTime"] += mine[i]["lapTime"]
            src.remove(mine[i])
            broadcast({"type": "last_race_changed" if d.get("last") else "laps_changed", "pilot": d["slot"]})
            return self.reply({"ok": True})
        if p == "/api/race/save":
            had = bool(r["laps"])
            # Kept until the next start, as the timer does (the RSSI view after Clear).
            r["last"] = {"laps": [dict(l) for l in r["laps"]], "elapsed": race_elapsed(),
                         "file": "race_001.csv" if had else ""} if had else None
            r.update(running=False, paused=False, elapsed=0.0, laps=[], epoch=r["epoch"] + 1)
            broadcast({"type": "race_clear"})
            return self.reply({"ok": True, "saved": False, "reason": "nosd" if had else "empty"})
        if p == "/api/sd/files/delete":
            gone = SD_FILES.pop(d.get("path", "").lstrip("/"), None)
            return self.reply({"ok": gone is not None})
        if p == "/api/laps/recount":   # race::Core::replaceSlot on gate::findPasses
            slot, en, ex = int(d.get("slot", -1)), int(d.get("enter", 0)), int(d.get("exit", 0))
            on_last = not (r["running"] or r["paused"] or r["laps"])
            if (on_last and not r.get("last")) or not 0 <= slot < 8 or en <= ex:
                return self.reply({"ok": False, "reason": "cannot"}, 409)
            src = r["last"]["laps"] if on_last else r["laps"]
            race_ms, vals = rssi_record(slot)
            found, inside, peak, at = [], False, 0, 0
            for i, x in enumerate(vals):
                if not inside:
                    if x >= en:
                        inside, peak, at = True, x, i
                    continue
                if x > peak:
                    peak, at = x, i
                if x > ex:
                    continue
                inside = False
                found.append(at * 40 + 20)
            had, t = [], 0   # passes counted already keep their own time
            for l in src:
                if l["slot"] == slot:
                    t += l["lapTime"]
                    had.append(t)
            found = [next((h for h in had if abs(h - f) <= 400), f) for f in found]
            cd = state["settings"].get("cooldownMs", 3000)
            kept, last = [], None
            for t in found:
                if t >= race_ms or (last is not None and t - last < cd):
                    continue
                kept.append(t)
                last = t
            others = [l for l in src if l["slot"] != slot]
            t0 = now_ms() - race_ms
            mine, prev = [], 0
            for t in kept:
                mine.append({"slot": slot, "lapTime": t - prev, "ts": t0 + t})
                prev = t
            merged = sorted(others + mine, key=lambda l: l["ts"])
            if on_last:
                r["last"]["laps"] = merged
            else:
                r["laps"] = merged
            pid = state["active"][slot]
            if 0 <= pid < len(state["pilots"]):
                state["pilots"][pid].update(enter=en, exit=ex)
                broadcast({"type": "calib", "id": pid, "enter": en, "exit": ex})
            broadcast({"type": "last_race_changed" if on_last else "laps_changed", "pilot": slot, "saved": on_last})
            return self.reply({"ok": True, "passes": len(kept)})
        if p == "/api/laps/manual":   # the admin's lap button: a pass now
            r = state["race"]
            slot = int(d.get("slot", -1))
            if not r["running"] or not 0 <= slot < 8:
                return self.reply({"ok": False, "reason": "not racing"}, 409)
            mine = [l for l in r["laps"] if l["slot"] == slot]
            ts = now_ms()
            lap_ms = ts - (mine[-1]["ts"] if mine else int(r["t0"] * 1000))
            if len(r["laps"]) < MAX_LAPS:
                r["laps"].append({"slot": slot, "lapTime": lap_ms, "ts": ts})
            broadcast({"type": "lap", "pilot": slot, "lapTime": lap_ms, "lapCount": len(mine) + 1, "ts": ts})
            return self.reply({"ok": True})
        if p == "/api/radio_uid":
            if d.get("token", "") not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            ph = next((ph for ph in RADIOS if uid_tag(ph) == d.get("tag")), None)
            if ph is None:
                return self.reply({"ok": False, "reason": "radio"}, 409)
            return self.reply({"ok": True, "uid": uid_text(ph)})
        if p == "/api/net/wifi-qr":
            if d.get("token", "") not in live_sessions():
                return self.reply({"ok": False, "reason": "login"}, 403)
            return self.reply({"ssid": state["net"].get("staSsid") or "MyRouter", "pass": "router-pass"})
        if p == "/api/sd/erase":
            if d.get("password") != state["password"]:
                return self.reply({"ok": False, "reason": "password"}, 401)
            n = len(SD_FILES)
            SD_FILES.clear()
            # As the firmware: started at once, the result on the WebSocket.
            threading.Timer(1.5, lambda: broadcast({"type": "sd_erased", "ok": True, "removed": n})).start()
            return self.reply({"ok": True, "started": True})
        if p == "/api/clock":
            return self.reply({"ok": True})
        if p == "/api/sd/pilots/backup":
            name = time.strftime("pilots_%Y%m%d_%H%M.csv")
            csv = "\ufeffname,yomi,freq\n" + "".join(f"{x['name']},{x.get('yomi') or ''},{x.get('freq') or 0}\n" for x in state["pilots"])
            SD_FILES[name] = (csv.encode(), int(time.time()))
            return self.reply({"ok": True, "file": name})
        if p == "/api/sd/pilots/restore":
            name = d.get("path", "/pilots.csv").lstrip("/")
            if not re.fullmatch(r"pilots(_\d{8}_\d{4})?\.csv", name) or name not in SD_FILES:
                return self.reply({"error": "no such backup"}, 503)
            return self.reply({"ok": True, "pilots": len(state["pilots"])})
        return self.reply({"ok": True})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    PORT = port
    print(f"mock FPV C5 Lap Timer on http://localhost:{port}")
    def telemetry():   # the firmware's 10 Hz rssi_all and 1 Hz status
        n = 0
        while True:
            time.sleep(0.1)
            # Sample RSSI for the assigned slots: a floor with noise and a
            # gate pass every few seconds (for the race cards and calibration).
            t = time.monotonic()
            p = []
            for s, ri in enumerate(state["active"]):
                if ri < 0:
                    continue
                phase = (t + s * 1.7) % 6.0
                v = 120 + int(15 * ((n * 7 + s * 13) % 10) / 10)
                if phase < 0.8:
                    v += int(420 * (1 - abs(phase - 0.4) / 0.4))
                cr = v > 350
                c = EDGES.setdefault(s, {"cr": False, "en": 0, "ex": 0})
                if cr != c["cr"]:   # the gate tones follow these counters (as src/race.cpp)
                    c["cr"] = cr
                    if cr:   # none within the cooldown (gate::ToneGate, on the entry's time)
                        c["on"] = t - c.get("last", -1e9) >= state["settings"].get("cooldownMs", 3000) / 1000
                        if c["on"]:
                            c["last"] = t
                    if c.get("on"):
                        c["en" if cr else "ex"] = (c["en" if cr else "ex"] + 1) & 0xFFFF
                p.append({"pilot": s, "rssi": v, "crossing": cr, "signal": True, "en": c["en"], "ex": c["ex"]})
            loud = time.monotonic() < MIC_LOUD["until"]
            lvl = MIC_LOUD["lvl"] if loud else 36 + (n * 7) % 9
            msg = {"type": "rssi_all", "ts": now_ms(), "p": p}
            if MIC_PRESENT:
                msg["mic"] = lvl
            broadcast(msg, admins_only=True)
            r = state["race"]
            if not MIC_PRESENT:
                pass
            elif loud and MIC["falseStart"] and r.get("phase") == "countdown" and lvl >= MIC["fsLvl"]:
                r["seq"] = None
                r["phase"] = None
                MIC_LOUD["until"] = 0
                broadcast({"type": "false_start"})
                broadcast({"type": "race_stop", "elapsed": 0})
                r.update(running=False, paused=False, elapsed=0.0, laps=[], epoch=r["epoch"] + 1)
                broadcast({"type": "race_clear"})
            n += 1
            if n % 5 == 0:
                enforce_viewers()
            if n % 10 == 0:
                auto_assign()
                r = state["race"]
                act = sum(1 for a in state["active"] if a >= 0)
                broadcast({"type": "c5", "cpuTemp": 47 + (n // 10) % 3, "wifi": mock_wifi(n), "bat": ({"vbat": mock_vbat(), **({"low": True} if mock_vbat() < NOTIFY["vbatAlarm"] else {})} if NOTIFY["vbatOn"] else {}), "online": True, "scanning": True, "state": "SCAN", "fw": "1.0", "gain": 30,
                           "records": n * 100 * act, "gaps": 0, "bad": 0,
                           "rate": [1000 if a >= 0 else 0 for a in state["active"]], "elrs": {"enabled": state["elrs"]["enabled"], "connected": state["elrs"]["enabled"], "peer": "UART",
                           "watch": link_watch(), "linkAge": 0 if any(l.get("reporting") is not None for l in RADIOS.values()) else -1,
                           "rdFilter": link_watch(), "rdIgn": 0, "rxLost": 0, "rdN": 0, "pace": int(link_watch()),
                           **({"rdAns": 1 if link_watch() else 0} if state["elrs"]["rdBind"] else {})},
                           "links": links_json(), "cand": cand_json(),
                           "race": {"run": r["running"], "paused": r["paused"], "el": int(race_elapsed() * 1000),
                                    "now": now_ms(), "laps": len(r["laps"]), "epoch": r["epoch"],
                                    "wait": max(0, int((r.get("waitEnd", 0) - time.monotonic()) * 1000)) if r.get("waitEnd") else 0,
                                    **({"ready": max(1, int((r["readyEnd"] - time.monotonic()) * 1000))}
                                       if r.get("readyEnd", 0) > time.monotonic() else {})}})
    threading.Thread(target=telemetry, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
