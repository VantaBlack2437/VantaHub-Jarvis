#!/usr/bin/env python3
"""
Turn ~/briefs/latest.txt into audio with VoiceStudio's local OpenAI-compatible API.

Runs AFTER brief.py (which stops koboldcpp), so the GPU's VRAM is free for the TTS engine.
Paragraphs are rendered one at a time and cached, so a slow engine can't time out the whole
brief and a crashed run resumes where it stopped.

    python speak.py            # render latest.txt -> ~/briefs/latest.wav
    python speak.py --voices   # list the voice profiles VoiceStudio knows about
    python speak.py --check    # test-render one line per matching voice and show any errors
"""
import array
import json
import math
import operator
import pathlib
import re
import subprocess
import sys
import time
import wave

import httpx

# ============================ CONFIG ============================
OUT = pathlib.Path.home() / "briefs"
BASE = "http://127.0.0.1:3900"
VOICE_NAME = "jarvis"        # matched case-insensitively against your voice profile names
VOICE_ID = ""                # or paste the profile id here to skip the lookup
START_CMD = []               # optional: command that starts the VoiceStudio backend headless,
                             # e.g. ["docker", "start", "omnivoice"]. Leave empty if it's already running.
REQUEST_TIMEOUT = 1800       # seconds per paragraph; slow engines are fine overnight
PAUSE_SECONDS = 0.5          # silence between paragraphs
RETRY_WAIT = 30              # seconds to wait between retries (the GPU may still be freeing up)

client = httpx.Client(timeout=REQUEST_TIMEOUT)


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def healthy():
    try:
        return client.get(f"{BASE}/health", timeout=5).status_code == 200
    except Exception:
        return False


def ensure_backend():
    if healthy():
        return
    if START_CMD:
        log(f"starting VoiceStudio backend: {' '.join(START_CMD)}")
        subprocess.Popen(START_CMD)
        for _ in range(60):
            time.sleep(5)
            if healthy():
                return
    sys.exit("VoiceStudio backend isn't reachable on " + BASE +
             " - start it (or set START_CMD in speak.py) and rerun.")


def list_voices():
    data = client.get(f"{BASE}/v1/audio/voices").json()
    if isinstance(data, dict):
        data = data.get("voices") or data.get("profiles") or []
    return [v for v in data if isinstance(v, dict)]


def find_voice():
    if VOICE_ID:
        return VOICE_ID
    voices = list_voices()
    for v in voices:
        if VOICE_NAME.lower() in str(v.get("name", "")).lower():
            return str(v.get("id"))
    names = ", ".join(str(v.get("name")) for v in voices) or "none"
    sys.exit(f"No voice profile matching '{VOICE_NAME}'. Available: {names}. "
             "Set VOICE_NAME or VOICE_ID in speak.py.")


def synthesize(text, voice, dest):
    last = ""
    for attempt in range(1, 4):
        try:
            r = client.post(f"{BASE}/v1/audio/speech", json={
                "model": "tts-1", "voice": voice, "input": text, "response_format": "wav"})
            if r.status_code == 200 and r.content:
                dest.write_bytes(r.content)
                return
            last = f"HTTP {r.status_code}: {r.text[:500]}"
        except httpx.HTTPError as e:
            last = str(e)
        log(f"attempt {attempt}/3 failed: {last}")
        time.sleep(RETRY_WAIT)
    sys.exit(f"VoiceStudio could not render this paragraph. Last error: {last}")


def check_voices():
    """python speak.py --check : try one short line with every matching voice (and a preset) to find what works."""
    for v in list_voices():
        name = str(v.get("name", ""))
        if VOICE_NAME.lower() in name.lower() or str(v.get("id")) == "alloy":
            t = time.time()
            r = client.post(f"{BASE}/v1/audio/speech", json={
                "model": "tts-1", "voice": str(v.get("id")),
                "input": "Good morning. All systems are online.", "response_format": "wav"})
            result = f"OK, {len(r.content)} bytes" if r.status_code == 200 else f"HTTP {r.status_code}: {r.text[:300]}"
            print(f"{v.get('id')} ({name}) -> {result} in {time.time() - t:.0f}s")


def join_wavs(paths, out):
    with wave.open(str(paths[0]), "rb") as first:
        params = first.getparams()
    silence = b"\x00" * (int(params.framerate * PAUSE_SECONDS) * params.nchannels * params.sampwidth)
    with wave.open(str(out), "wb") as wo:
        wo.setparams(params)
        for i, p in enumerate(paths):
            with wave.open(str(p), "rb") as wi:
                wo.writeframes(wi.readframes(wi.getnframes()))
            if i < len(paths) - 1:
                wo.writeframes(silence)


# ============================ TIMELINE (captions + weather scene) ============================
# The dashboard follows latest.timeline.json while the audio plays: which part of the brief is being
# spoken (to move the sphere aside for the weather) and what to show as captions. Because each paragraph
# is rendered on its own, paragraph start/end times are exact. Inside a paragraph, sentence boundaries are
# found from the pauses in the audio, falling back to a split proportional to text length.
KNOWN_KINDS = {"weather", "world", "tech", "events", "japan"}


def _sentences(text):
    parts = re.split(r'(?<=[.!?])\s+(?=[A-Z"\'\u201c(])', text.strip())
    return [p.strip() for p in parts if p.strip()]


def _chunks(sentence, maxlen=90):
    """Split a long sentence into caption-sized pieces, preferably at commas."""
    if len(sentence) <= maxlen:
        return [sentence]
    out, cur = [], ""
    for piece in re.split(r"(?<=[,;:])\s+", sentence):
        if cur and len(cur) + 1 + len(piece) > maxlen:
            out.append(cur)
            cur = piece
        else:
            cur = f"{cur} {piece}".strip()
    if cur:
        out.append(cur)
    final = []
    for c in out:                                   # no commas to split on: cut at a word boundary
        while len(c) > maxlen * 1.3:
            cut = c.rfind(" ", 0, maxlen)
            cut = cut if cut > 20 else maxlen
            final.append(c[:cut].strip())
            c = c[cut:].strip()
        final.append(c)
    return final


def _envelope(path):
    """(duration in s, loudness per 10 ms) for a 16-bit PCM wav; loudness is None for other formats."""
    with wave.open(str(path), "rb") as w:
        rate, nch, sw, n = w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()
        raw = w.readframes(n)
    dur = n / rate
    if sw != 2:
        return dur, None
    a = array.array("h")
    a.frombytes(raw)
    if sys.byteorder == "big":
        a.byteswap()
    mono = a[::nch]
    hop = max(1, rate // 100)
    env = []
    for i in range(0, len(mono) - hop + 1, hop):
        s = mono[i:i + hop]
        env.append(math.sqrt(sum(map(operator.mul, s, s)) / hop))
    return dur, env


def _gaps(env, min_len=0.12):
    """(first voiced time, last voiced time, [(gap start, gap end)...]) using a loudness threshold."""
    if not env:
        return None
    peak = max(env)
    if peak < 50:
        return None
    thr = peak * 0.04
    voiced = [i for i, v in enumerate(env) if v >= thr]
    if not voiced:
        return None
    v0, v1 = voiced[0], voiced[-1] + 1
    gaps, i = [], v0
    while i < v1:
        if env[i] < thr:
            j = i
            while j < v1 and env[j] < thr:
                j += 1
            if (j - i) >= min_len * 100:
                gaps.append((i / 100, j / 100))
            i = j
        else:
            i += 1
    return v0 / 100, v1 / 100, gaps


def _pick_boundaries(gaps, lens, v0, v1):
    """Choose which pauses are the sentence ends: long pauses near where the text length says they should be."""
    n = len(lens) - 1
    if n <= 0:
        return []
    D, total, exp, cum = max(v1 - v0, 0.01), sum(lens) or 1, [], 0
    for k in range(n):
        cum += lens[k]
        exp.append(v0 + D * cum / total)
    if len(gaps) < n:
        return [(e, e) for e in exp]                # not enough pauses found: proportional split
    cost = lambda k, g: 4.0 * abs((g[0] + g[1]) / 2 - exp[k]) / D - 2.0 * (g[1] - g[0])
    INF, G = float("inf"), len(gaps)
    dp = [[INF] * G for _ in range(n)]
    back = [[-1] * G for _ in range(n)]
    for j in range(G):
        dp[0][j] = cost(0, gaps[j])
    for k in range(1, n):
        for j in range(k, G):
            best, bi = INF, -1
            for i in range(k - 1, j):
                if dp[k - 1][i] < best:
                    best, bi = dp[k - 1][i], i
            if bi >= 0:
                dp[k][j], back[k][j] = best + cost(k, gaps[j]), bi
    j = min(range(G), key=lambda j: dp[n - 1][j])
    if dp[n - 1][j] == INF:
        return [(e, e) for e in exp]
    pick = []
    for k in range(n - 1, -1, -1):
        pick.append(gaps[j])
        j = back[k][j]
    return pick[::-1]


def _paragraph_cues(text, dur, env):
    """Caption cues for one paragraph; times are relative to the paragraph's own start."""
    sents = _sentences(text) or [text.strip()]
    info = _gaps(env)
    v0, v1, gaps = info if info else (0.0, dur, [])
    bounds = _pick_boundaries(gaps, [len(s) for s in sents], v0, v1)
    cues, start = [], v0
    for k, s in enumerate(sents):
        end = bounds[k][0] if k < len(bounds) else v1
        nxt = bounds[k][1] if k < len(bounds) else v1
        pieces = _chunks(s)
        total, t = sum(len(p) for p in pieces) or 1, start
        for p in pieces:
            d = max(end - start, 0.2) * len(p) / total
            cues.append({"start": t, "end": t + d, "text": p})
            t += d
        start = nxt
    return cues


def build_timeline(paragraphs, parts, final):
    segs, cues, offset = [], [], 0.0
    for i, (text, path) in enumerate(zip(paragraphs, parts)):
        dur, env = _envelope(path)
        m = re.match(r"\s*(\w+)\.", text)
        kind = "greeting" if i == 0 else (m.group(1).lower() if m and m.group(1).lower() in KNOWN_KINDS else "other")
        segs.append({"kind": kind, "start": round(offset, 2), "end": round(offset + dur, 2)})
        for c in _paragraph_cues(text, dur, env):
            cues.append({"start": round(offset + c["start"], 2), "end": round(offset + c["end"], 2), "text": c["text"]})
        offset += dur + PAUSE_SECONDS
    tl = {"version": 1, "date": time.strftime("%Y-%m-%d"), "duration": round(offset - PAUSE_SECONDS, 2),
          "wavBytes": final.stat().st_size, "segments": segs, "cues": cues}
    tmp = OUT / "latest.timeline.json.tmp"
    tmp.write_text(json.dumps(tl, ensure_ascii=False))
    tmp.replace(OUT / "latest.timeline.json")        # the dashboard checks wavBytes so it never mixes runs
    log(f"timeline written: {len(segs)} sections, {len(cues)} captions")


def main():
    ensure_backend()
    if "--check" in sys.argv:
        check_voices()
        return
    if "--voices" in sys.argv:
        for v in list_voices():
            print(v.get("id"), "-", v.get("name"))
        return
    text = (OUT / "latest.txt").read_text().strip()
    if not text:
        sys.exit("latest.txt is empty")
    voice = find_voice()
    tag = re.sub(r"[^\w.-]", "_", voice)                       # cache per voice, so changing voice re-renders
    day_dir = OUT / "audio" / f"{time.strftime('%Y-%m-%d')}-{tag}"
    day_dir.mkdir(parents=True, exist_ok=True)
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    parts = []
    for i, para in enumerate(paragraphs, 1):
        dest = day_dir / f"{i:02d}.wav"
        if not (dest.exists() and dest.stat().st_size > 1000):    # resume: skip finished parts
            log(f"rendering paragraph {i}/{len(paragraphs)} ({len(para)} chars)")
            synthesize(para, voice, dest)
        parts.append(dest)
    final = day_dir / "brief.wav"
    join_wavs(parts, final)
    tmp = OUT / "latest.wav.tmp"                       # write then rename: readers never see a half file
    tmp.write_bytes(final.read_bytes())
    tmp.replace(OUT / "latest.wav")
    try:
        build_timeline(paragraphs, parts, final)
    except Exception as e:                          # captions are a bonus: never lose the audio over them
        log(f"timeline failed ({e}); captions and the weather scene will be off")
        (OUT / "latest.timeline.json").unlink(missing_ok=True)
    log(f"audio ready: {OUT / 'latest.wav'}")


if __name__ == "__main__":
    main()
