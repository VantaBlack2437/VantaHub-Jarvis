# VantaHub × Jarvis

**A self-hosted wall dashboard, plus a local-LLM "Jarvis" that researches the news overnight and reads you a spoken, captioned morning briefing. It runs on a ten-year-old GPU.**

![The weather scene: the voice-reactive sphere moves left while a themed weather card fades in](docs/images/weather-scene.jpg)

Everything runs on your own machine: no cloud LLM, no subscription. The only things that leave the box are the public news feeds it reads and one free weather API call.

---

## What's in the box

| Folder | What it is |
|---|---|
| [`vantahub/`](vantahub) | **The dashboard.** A zero-dependency Node server that drives a wall display (clock, events, heatmaps, projects, weekly goals, live CPU/GPU/RAM) and a phone-friendly control panel. |
| [`jarvis/`](jarvis) | **The overnight job.** Collects news with plain Python, uses a small local LLM to rank and summarise it, adds today's weather, then speaks it in a cloned voice. Scheduled with systemd. |
| [`tests/`](tests) | Automated tests for the weather module, the caption timing, and the dashboard API. |
| [`docs/`](docs) | Detailed setup, internals, and troubleshooting. |

## Highlights

- **A briefing in your own voice, offline.** Weather, then world, tech, local events and Japan news (all configurable), spoken through [VoiceStudio](https://github.com/debpalash/VoiceStudio) with a voice you cloned.
- **The LLM reads; Python decides.** Plain code fetches, schedules and validates. The model only scores and summarises small pieces, so a 7B model on 6 GB of VRAM is enough. Events are checked strictly (date, place, month present in the source), so the model can't invent them.
- **A sphere that moves with the voice.** About 1,400 glowing dots driven by the audio's frequency spectrum. It fades in when the briefing starts and out when it ends.
- **A weather scene.** When Jarvis reaches the weather, the sphere shrinks to the left and a card in your dashboard's theme fades in on the right: an animated icon, the temperatures, rain chance, UV, wind, sunrise and sunset. Then it fades and the sphere returns to centre.
- **Live captions.** Short lines that follow the voice, timed from the pauses in the audio itself.
- **GPU-aware.** The wall-display browser is closed right before the LLM starts and reopened around 05:00, so they never fight over the GPU.
- **Play it from your phone.** One tap on the control panel (PIN-protected) starts the briefing on the wall display. Or press `B` on the display itself.

## A morning, start to finish

```
01:30   brief.timer fires
          ├─ kiosk.sh stop            close the wall-display Firefox (frees the GPU)
          ├─ brief.py                 start koboldcpp -> collect + summarise news
          │                           -> search for events -> fetch weather -> write the brief
          │                           -> stop koboldcpp
          └─ speak.py                 render each paragraph in your voice via VoiceStudio
                                      -> join into one audio file -> build the caption timeline
~05:00  kiosk-start.timer fires
          └─ kiosk.sh start           open the dashboard fullscreen (waits if the job is still running)
any time  tap Play on your phone  (or press B on the display)
          └─ the display plays latest.wav behind the sphere, with captions and the weather scene
```

On a GTX 1060 the whole overnight run takes roughly 20 minutes (about 7 for the news pass, about 10 for the voice).

## Screenshots

**Sphere and captions** while the voice reads the news:

![Sphere with captions](docs/images/sphere-captions.jpg)

**The weather card follows your theme** (top row: one card in all four themes; bottom row: other weather types):

![Weather card across themes and weather types](docs/images/weather-themes.jpg)

<table>
<tr>
<td width="62%"><b>The dashboard itself</b><br><img src="docs/images/dashboard.jpg" alt="Wall display"></td>
<td width="38%"><b>Control panel on a phone</b><br><img src="docs/images/control-panel.jpg" alt="Control panel with the Morning brief card"></td>
</tr>
</table>

Screenshots use the dashboard's built-in demo data and a generated stand-in voice.

## Repository layout

```
VantaHub-Jarvis/
├── vantahub/                  the dashboard (Node 18+, no dependencies)
│   ├── server.js              HTTP + live updates (SSE) + state, stats, GitHub/LeetCode sync
│   ├── brief-routes.js        morning-brief endpoints: info, audio streaming, play/stop
│   └── public/
│       ├── display.*          the wall display
│       ├── control.*          the phone/laptop control panel
│       └── brief.js / .css    the sphere, weather scene and captions overlay
├── jarvis/                    the overnight job (Python 3.11+)
│   ├── brief.py               collect -> summarise -> build the brief (+ koboldcpp lifecycle)
│   ├── speak.py               brief text -> audio via VoiceStudio, plus the caption timeline
│   ├── weather.py             today's forecast from Open-Meteo
│   ├── kiosk.sh               start/stop the wall-display Firefox safely
│   ├── install-units.sh       installs the systemd units with your real paths
│   └── systemd/               brief + kiosk timers and services, dashboard service
├── tests/                     python -m unittest  +  node --test
└── docs/                      setup.md, how-it-works.md, troubleshooting.md
```

## Requirements

| | |
|---|---|
| **OS** | Linux with systemd (developed on Manjaro/KDE). The dashboard alone runs anywhere Node does. |
| **GPU** | Developed on an NVIDIA **GTX 1060 6 GB**. Any card that can run a 7B Q4 model works; more VRAM means more headroom. |
| **Node** | 18 or newer (for the dashboard and its tests). |
| **Python** | 3.11 or newer. |
| **LLM server** | [koboldcpp](https://github.com/LostRuins/koboldcpp) and a 7B instruct GGUF, e.g. Qwen2.5-7B-Instruct Q4_K_M (about 4.7 GB). |
| **Voice** | [VoiceStudio](https://github.com/debpalash/VoiceStudio) running locally with a cloned voice profile. |
| **Browser** | Firefox 71 or newer, for the kiosk window. |

## Quick start

> The first three steps get you the dashboard and a working brief. [`docs/setup.md`](docs/setup.md) has every detail (GPU drivers, model download, voice cloning).

**1. Get the code**

```bash
git clone https://github.com/VantaBlack2437/VantaHub-Jarvis.git
cd VantaHub-Jarvis
```

**2. Try the dashboard** (two minutes, nothing else needed). Run it in its own terminal and leave it running:

```bash
cd vantahub
node server.js
```

It prints the wall display URL (`http://localhost:8787/display`), the control panel URL for your phone, and a PIN (generated on first run, stored in `vantahub/data/config.json`). The first launch shows demo data: use **Settings → Start fresh** to clear it.

**3. Set up Jarvis** (in a second terminal, from the repository root)

```bash
cd jarvis
python -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Then, in short (details in [`docs/setup.md`](docs/setup.md)):

1. Put `koboldcpp-linux-x64` in `~/llm/` and a GGUF model in `~/llm/models/`. Adjust `KCPP_BIN` and `MODEL` at the top of `brief.py` if yours differ.
2. Start VoiceStudio, choose an engine, and clone a voice (with the transcript of your reference clip). Check it with `python speak.py --voices`, then set `VOICE_ID` in `speak.py`.
3. Set your location in `weather.py` (`PLACE`: coordinates, or just a name).
4. Run a quick end-to-end test:

```bash
.venv/bin/python weather.py                          # prints today's forecast
.venv/bin/python brief.py --test                     # ~2 min: a small brief, weather included
.venv/bin/python speak.py                            # renders audio + caption timeline
```

**4. Put it on the wall and schedule it**

```bash
./kiosk.sh setup        # separate Firefox profile: autoplay allowed, no popups
./kiosk.sh start        # opens the dashboard fullscreen
./install-units.sh --enable    # nightly brief at 01:30, wall display at ~05:00
```

`--enable` also runs the dashboard server as a systemd service. If you prefer to start the server yourself, enable only the two timers: `systemctl --user enable --now brief.timer kiosk-start.timer`.

**5. Play it**: tap **Play** in the control panel (it asks for the PIN), or press **B** on the wall display. **Esc** stops it.

## Using it

| Where | Control | What it does |
|---|---|---|
| Control panel | **Play** / **Stop** | Starts or stops the briefing on the wall display. Asks for the PIN. |
| Control panel | **Read** | Shows the full text of today's brief. |
| Wall display | `B` | Play or stop the briefing. |
| Wall display | `Esc` | Stop the briefing. |
| Wall display | `F` | Toggle fullscreen. |

If no wall display is open when you press Play, the control panel tells you instead of failing silently.

## Configuration

Most settings are plain constants at the top of each script.

| File | Setting | Meaning |
|---|---|---|
| `jarvis/brief.py` | `KCPP_BIN`, `MODEL`, `GPU_LAYERS`, `CTX` | koboldcpp binary, model file, how many layers go on the GPU, context size |
| `jarvis/brief.py` | `NEWS` | feeds per section, how many items to read and keep, and the focus used to score them |
| `jarvis/brief.py` | `EVENTS` | search queries and hand-picked pages for local and Japan-related events |
| `jarvis/brief.py` | `EVENT_WINDOW_DAYS`, `MAX_RUNTIME_H`, `NAME` | how far ahead to report, a safety cut-off, greeting name |
| `jarvis/weather.py` | `PLACE` | coordinates, or a place name to look up; env vars `WEATHER_LAT`, `WEATHER_LON`, `WEATHER_NAME` override |
| `jarvis/speak.py` | `VOICE_ID` / `VOICE_NAME`, `BASE`, `START_CMD` | which voice profile, where VoiceStudio listens, an optional command to start it |
| `jarvis/kiosk.sh` | `KIOSK_URL`, `KIOSK_PROFILE`, `KIOSK_FIREFOX`, `KIOSK_WAIT_MIN` | environment variables for the wall-display window |
| `vantahub/` | `PORT`, `HOST`, `VANTA_PIN`, `GITHUB_TOKEN`, `FAKE_STATS`, `BRIEF_DIR` | environment variables for the server (see [`vantahub/README.md`](vantahub/README.md)) |

The defaults (feeds, event queries, the Hyderabad location) are one person's; change them freely.

Handy commands:

```bash
.venv/bin/python brief.py --page https://example.org/events   # see what the event extractor makes of one page
.venv/bin/python speak.py --voices                            # list voice profiles
.venv/bin/python speak.py --check                             # test-render one line per matching voice
./kiosk.sh status                                             # is the wall-display browser running?
```

## How it works (short version)

- **News:** download RSS feeds, keep items from the last ~36 hours, skip what has been seen, read the article, then the LLM gives each item a 0-10 score and a one-or-two-sentence summary. The top items per section become a short spoken paragraph.
- **Events:** DuckDuckGo searches plus hand-picked pages; the LLM extracts candidate events; Python accepts only those with a date in the window, a matching place, and the date's month present in the page text.
- **Weather:** one call to [Open-Meteo](https://open-meteo.com), turned into sentences by a template (no LLM involved).
- **Voice:** each paragraph is rendered separately (so a slow engine can't time out the whole brief), then joined. Because each paragraph's length is known, and pauses in the audio mark sentence ends, the exact moment the weather starts and every caption can be computed.
- **Display:** the audio plays through a Web Audio analyser whose spectrum drives the sphere; the timeline drives the weather scene and captions.

The full story, including file formats and the caption algorithm, is in [`docs/how-it-works.md`](docs/how-it-works.md).

## Tests

```bash
pip install httpx
./tests/run_all.sh        # python -m unittest discover -s tests  +  node --test tests/dashboard.test.js
```

They cover the weather phrasing and retries, caption timing against synthetic speech with known pauses, and the dashboard API (PIN checks, audio ranges, live delivery to displays, stale or corrupt timelines). The tests use temporary folders and never touch your `data/`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `speak.py` gets HTTP 500: "needs the words spoken in a voice-clone reference" | The voice profile has no transcript. Add the exact words of the reference clip. |
| VoiceStudio: "A file this engine needs is missing or unreadable" | Your VoiceStudio build lacks the engine's native runtime; the AppImage build includes it. |
| Every paragraph sounds like a different person | You are using a preset voice, not a cloned profile. |
| Events section always empty | Search returned nothing; add hand-picked pages to `EVENTS`. |
| No captions or weather scene | `latest.timeline.json` is missing or stale: run `speak.py` again. |
| Timers do not fire overnight | Run `loginctl enable-linger $USER`, and make sure the PC does not suspend. |

More in [`docs/troubleshooting.md`](docs/troubleshooting.md).

## Security and privacy

- **PIN.** Anyone on your network can *see* the dashboard; only someone with the PIN can *change* it, and that includes pressing Play.
- **Keep it off the internet.** Do not port-forward the server. For access away from home, use something like [Tailscale](https://tailscale.com).
- **Your data stays local.** `vantahub/data/` (state, backups, PIN, optional GitHub token) is in `.gitignore`. Check `git status` before you push.
- **The brief endpoints** read exactly three fixed files from the brief folder (`latest.json`, `latest.wav`, `latest.timeline.json`) and never take a path from the request.
- **Voice cloning.** Only clone voices you have the right to use.

## Status and known limitations

- **Maturity.** This is a personal project. The pieces were each tested end to end during development, and the automated tests above run green. The scheduled overnight run and the 05:00 wall-display start are the newest parts, so expect to tune them on your machine.
- **Event discovery is the weak spot.** DuckDuckGo plus a small local model finds far less than a real search engine. Hand-picked pages work much better.
- **Caption timing is estimated** from the pauses in the audio, with a split by text length as a fallback. Expect it to be right to within a fraction of a second, not frame-perfect.
- **Small-model quirks.** A 7B model occasionally blends details of two stories. The prompts push against it; a larger model helps.
- **Linux focus.** The dashboard runs on Windows too, but the kiosk script, systemd units and VoiceStudio setup are Linux-oriented.
- **Browsers.** The sphere and overlay were checked in Chromium and written to work in Firefox, the kiosk browser. Check it on your machine.

## Ideas for later

- Pull event research from a better search source (for example a scheduled assistant chat that saves its results somewhere machine-readable).
- Optional auto-play at a set wake time.
- More scenes (for example cards for the top news items).
- Headless VoiceStudio start for fully unattended mornings.

## Acknowledgements

- [Open-Meteo](https://open-meteo.com) for the free weather API (free for non-commercial use; see their terms and attribution requirements).
- [koboldcpp](https://github.com/LostRuins/koboldcpp) and [llama.cpp](https://github.com/ggml-org/llama.cpp) for local inference; [Qwen](https://github.com/QwenLM/Qwen2.5) for the default model.
- [VoiceStudio](https://github.com/debpalash/VoiceStudio) and the OmniVoice model for local voice cloning.
- [trafilatura](https://github.com/adbar/trafilatura), [feedparser](https://github.com/kurtmckee/feedparser), [httpx](https://www.python-httpx.org) and [ddgs](https://pypi.org/project/ddgs/) for the collection side.
