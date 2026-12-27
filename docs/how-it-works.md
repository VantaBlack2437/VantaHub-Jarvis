# How it works

- [The design principle](#the-design-principle)
- [The overnight pipeline](#the-overnight-pipeline)
- [Files the job produces](#files-the-job-produces)
- [The voice step and the caption timeline](#the-voice-step-and-the-caption-timeline)
- [The dashboard side](#the-dashboard-side)
- [The wall-display lifecycle](#the-wall-display-lifecycle)
- [Security model](#security-model)

---

## The design principle

**Python decides; the LLM only reads.**

Small local models (4 to 8 billion parameters) are good at summarising a page and bad at running a multi-step research task with tools. So the job never lets the model drive. Plain code fetches pages, deduplicates, schedules, validates and assembles the brief. The model is called for narrow, checkable jobs: score this article, summarise it, list the events on this page, write three sentences from these four summaries.

That has three practical effects:

- it is predictable overnight (no agent loop that can wander off);
- it is fast on weak hardware, because every prompt is small;
- every claim the model makes about events is checked by code before it reaches the brief.

## The overnight pipeline

`jarvis/brief.py` runs these stages in order.

### 1. Start the model server

If nothing is listening on the koboldcpp port, `brief.py` launches it (with `--gpulayers`, `--contextsize 4096`, `--flashattention`), waits up to ten minutes for it to load, and stops it again when done, success or failure. If you already have a server running, it leaves it alone.

### 2. News (world, tech, Japan)

For each section in `NEWS`:

1. Download the RSS feeds (Google News RSS searches work as feeds too).
2. Keep entries from the last **36 hours** and skip anything already stored in the SQLite database, so you never hear the same story twice.
3. For sections with `fetch_full` (tech), download the article and extract its text with trafilatura. Otherwise use the feed's own summary. (Google News links are not fetched.)
4. Ask the model for exactly two lines: `SCORE: 0-10` (relevance and importance for the section's `focus`) and `SUMMARY:` (one or two factual sentences using only what the text says).
5. Keep the highest scores above the section's `min_score`, up to `keep` items.
6. Ask the model to write the section's spoken paragraph from those summaries, with instructions to use one item per sentence, never merge details across items, and keep every name exactly as written.

A time budget (`MAX_RUNTIME_H`) stops collection if it runs long; the brief is still written from whatever was done.

### 3. Events (local and Japan-related)

1. Run web searches (`ddgs`: DuckDuckGo) for each query, read the result pages, and add any hand-picked pages from the config.
2. Ask the model to list upcoming events on each page as JSON.
3. Accept an event only if **all** of these hold:
   - the date parses and falls within `EVENT_WINDOW_DAYS` from today;
   - the location (or name) matches the bucket's place pattern;
   - the date's **month name appears in the page text** (or the ISO date does), so a model cannot conjure a date from nothing.
4. Store accepted events in SQLite, deduplicated by name and date. Events seen for the first time are flagged as new.

The spoken events sentence is a **template** filled from the stored events, not model prose, so it cannot drift. When nothing validates, the brief says so plainly instead of padding.

This stage is the weakest link: a web search plus a small model finds much less than a real search engine, and many event sites render with JavaScript. Hand-picked pages work far better than searches. `python brief.py --page URL` shows what the extractor sees on one page and why each event passes or fails.

### 4. Weather

`jarvis/weather.py` makes one call to the [Open-Meteo](https://open-meteo.com) forecast API (free, no key) for today's high and low, apparent temperature, rain probability and amount, UV index, wind, sunrise and sunset. A template turns it into sentences ("Today in Hyderabad, expect partly cloudy skies, with a high of 29 degrees and a low of 17..."), adding an umbrella warning at 60 percent or more, UV and wind notes only when they matter. WMO weather codes map to phrases and to the icon kind the card shows. If the call fails, the brief says it could not fetch the weather and carries on. No LLM is involved.

### 5. Assemble

Spoken order: greeting, weather, world, tech, events, Japan (news and events share one paragraph). Each is its own paragraph, labelled by its first word ("Weather.", "World.", ...). The structured version goes to `latest.json` for the dashboard.

## Files the job produces

All in `~/briefs/` by default.

| File | Content |
|---|---|
| `latest.txt` | The spoken brief, paragraphs separated by blank lines (input to `speak.py`). |
| `latest.json` | Structured brief: `date`, `spoken`, and `sections` (`weather` with its raw `data`, `world`, `tech`, `hyderabad_events`, `japan`), each with text, items or events. |
| `latest.wav` | The finished audio. Written atomically (temp file, then rename), so the dashboard never serves a half-written file. |
| `latest.timeline.json` | Section timings and captions for the audio (below). Includes the audio's byte size so a stale timeline is never paired with the wrong audio. |
| `YYYY-MM-DD.json` / `.md` | Dated copies of the brief. |
| `research.db` | SQLite: every scored news item and every accepted event. |
| `audio/<date>-<voice>/` | The per-paragraph audio cache. Re-running `speak.py` reuses it. |
| `kcpp.log` | koboldcpp's output. |

## The voice step and the caption timeline

`jarvis/speak.py` sends **one paragraph at a time** to VoiceStudio's OpenAI-compatible `/v1/audio/speech` endpoint, with three attempts and a wait between them (the GPU may still be freeing up after the LLM exits), and a 30-minute timeout per paragraph. Finished paragraphs are cached per date and voice, so a crash resumes where it stopped and changing the voice re-renders. The paragraphs are joined with 0.5 s of silence.

Because each paragraph is rendered separately, **its start and end in the final audio are known exactly**. That is how the display knows when the weather begins and ends.

### Sentence boundaries inside a paragraph

Captions need sentence timing too, and the engine does not provide it. `speak.py` reconstructs it from the audio:

1. Measure the loudness every 10 ms (16-bit PCM; other formats fall back, below).
2. Treat anything under 4 percent of the peak loudness as silence, and collect silent gaps of at least 120 ms. These are the candidate pauses.
3. Split the paragraph's text into sentences, and estimate where each boundary should fall from the proportion of characters so far.
4. Choose which pauses are the true sentence ends with a small dynamic-programming search over the pauses, minimising `4 x |position - expected| / duration - 2 x gap length` (seconds). Long pauses near the expected spot win, and commas, which have shorter pauses, lose.
5. Break any sentence longer than about 90 characters into caption-sized pieces, preferably at commas, timed in proportion to their length.

If there are too few pauses, or the audio is not 16-bit PCM, boundaries fall back to a split proportional to text length. On synthetic speech with known pauses the chosen boundaries were within about 10 ms of the truth; real speech is messier, so treat captions as accurate to a fraction of a second.

### `latest.timeline.json`

```json
{
  "version": 1,
  "date": "2026-12-26",
  "duration": 41.38,
  "wavBytes": 1986284,
  "segments": [
    { "kind": "greeting", "start": 0.0,  "end": 4.12 },
    { "kind": "weather",  "start": 4.62, "end": 19.04 },
    { "kind": "world",    "start": 19.54, "end": 29.51 }
  ],
  "cues": [
    { "start": 0.35, "end": 1.4,  "text": "Good morning." },
    { "start": 4.97, "end": 6.1,  "text": "Weather." }
  ]
}
```

`kind` comes from the paragraph's label (`greeting`, `weather`, `world`, `tech`, `events`, `japan`, or `other`). Times are seconds from the start of `latest.wav`.

## The dashboard side

### Endpoints added by `brief-routes.js`

| Request | Purpose |
|---|---|
| `GET /api/brief` | What the overnight job produced: `date`, `weather` (details for the card), `sections` (title and text), `audio` (size, updated time, URL) and `timeline` (or `null`). |
| `GET /brief/latest.wav` | The audio, with byte-range support so a player can seek. |
| `POST /api/op` with `{"op":"brief.play"}` or `{"op":"brief.stop"}` | Send the command to the wall displays. Requires the PIN (`x-pin` header), like every other write. Returns how many displays are connected. |
| `GET /api/stream?role=display` | The live event stream. Wall displays identify themselves with `role=display`, so the control panel can say "no wall display is open". |

Play and stop travel to the display as a `brief` server-sent event, `{"cmd":"play"|"stop"}`. These commands change no saved state, so they do not bump the revision or trigger a save. The server reads only three fixed files from the brief folder, and never builds a path from the request.

`/api/brief` ignores a timeline whose recorded `wavBytes` does not match the audio file, and a missing or corrupt timeline file. In both cases the sphere and sound still work, just without captions and the weather scene.

### The overlay (`public/brief.js`)

- **Audio and the sphere.** The audio element is routed through a Web Audio `AnalyserNode`. Each of about 1,400 points on a Fibonacci sphere belongs to one of 40 low frequency bins (neighbouring points share bins, so whole patches swell together). Loudness is compressed so loud speech does not saturate, with a quick attack and slower release. Blue is the base colour; white-blue only on real peaks. If analysis is unavailable, the sphere keeps a calm idle motion and the audio still plays.
- **Scenes.** Each frame, the overlay compares `audio.currentTime` with the timeline. During the weather segment the sphere eases to the left at about half size, and a moment later the weather card fades in on the right. Shortly before the segment ends the card fades out and the sphere eases back to the centre.
- **Captions.** The active cue is shown at the bottom and replaced as the audio moves on. (If there is no timeline, a plain date line is shown instead.)
- **The weather card** takes its colours from the dashboard's CSS variables (`--a`, `--a2`, `--panel`, `--line`, ...), so it follows the sakura, neon, aurora or ember theme with no extra configuration. Icons are inline SVG line art with gentle CSS animation (sun, partly cloudy, overcast, fog, rain, snow, storm). Japanese labels follow the dashboard's Bilingual setting, and times follow its clock setting. With the *Lite* effects setting, the dots are halved, the glow is dropped and the animations stop.
- **Autoplay.** If the browser blocks autoplay, the overlay shows "Tap to start your briefing". The kiosk profile allows autoplay, so this should not happen on the wall display.

The dashboard's own 04:00 auto-reload is suppressed while a briefing is playing.

## The wall-display lifecycle

`jarvis/kiosk.sh` exists for one reason: to stop the browser and the LLM from fighting over the GPU, without ever touching your normal browser.

- It uses a **dedicated Firefox profile** and identifies its processes by that profile path, so `stop` cannot match your everyday Firefox (tested against look-alike profile names).
- `brief.service` runs `kiosk.sh stop` as `ExecStartPre`, so the browser closes right before the LLM starts. The leading `-` means a failure to stop (nothing was running) does not abort the brief.
- `start` launches Firefox inside its own `systemd-run --user` unit, because a process started from a `oneshot` service would be killed when that service ended.
- Timer-launched services do not inherit the desktop session's variables, so `start` looks for `WAYLAND_DISPLAY` (a socket under `$XDG_RUNTIME_DIR`) or `DISPLAY` and `XAUTHORITY` itself.
- `start` waits while `brief.service` is active, then checks that the dashboard answers before launching.

## Security model

- Reads are open to the local network; writes (including Play) need the PIN.
- The PIN and any GitHub token live only in `vantahub/data/config.json`, which `.gitignore` excludes. The token is never sent to browsers.
- Do not expose the server to the internet. Use a private network overlay such as Tailscale for remote access.
- Brief files are served from a fixed set of names; there is no path parameter to abuse.
- VoiceStudio's API is called on `127.0.0.1` only.
