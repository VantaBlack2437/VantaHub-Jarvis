# VantaHub

A self-hosted wall dashboard: clock, events, heatmaps (Japanese, projects, GitHub, LeetCode, or anything you add), project progress + reports, weekly goals, and live CPU/GPU/RAM/temp/network.
You edit from your phone or laptop; the monitor updates instantly.

No dependencies. You only need **Node 18+** (https://nodejs.org).

## Run it (on the PC that drives the monitor)

```
node server.js
```

It prints three things:

| | |
|---|---|
| Wall display | `http://localhost:8787/display` |
| Control panel | `http://<your-pc-ip>:8787/` (open on phone / laptop) |
| PIN | needed to edit; generated on first run, saved in `data/config.json` |

Anyone on your network can *see* the dashboard; only someone with the PIN can *change* it.

First launch shows demo data. In the control panel go to **Settings → Start fresh** to clear it.

## Put it on the monitor

Open the display in kiosk mode, e.g. Chrome/Edge:

```
chrome --kiosk --autoplay-policy=no-user-gesture-required http://localhost:8787/display
```

On Linux with Firefox, [`../jarvis/kiosk.sh`](../jarvis/kiosk.sh) does this with a dedicated profile (autoplay allowed, no popups) and can close and reopen it on a schedule.

Auto-start on boot:
- **Windows:** Task Scheduler → "At log on" → run `node C:\path\to\vantahub\server.js`; put a shortcut to the kiosk command in `shell:startup`.
- **Linux:** a systemd user service running `node server.js`, plus an autostart entry for the browser.

## Update from anywhere (not just home Wi-Fi)

Install [Tailscale](https://tailscale.com) (free) on the PC and your phone, then open `http://<tailscale-ip>:8787/`. Nothing is exposed to the public internet. Don't port-forward this server.

Phone: open the control panel → browser menu → "Add to Home screen" for an app-like icon.

## GitHub and LeetCode

Settings → enter your usernames. The server syncs every 20 minutes.
- **GitHub:** works with just a username (reads your public contribution calendar). For exact counts and private contributions, paste a token (fine-grained, read-only) in Settings; it is stored only in `data/config.json` and never sent to browsers.
- **LeetCode:** username only. It counts *submissions per day*, plus total solved and contest rating.

## System stats

- CPU / RAM / network: all platforms.
- GPU: NVIDIA via `nvidia-smi` (ships with the driver); AMD on Linux.
- Temperatures: CPU temp works on Linux. Windows doesn't expose it without extra tools, so it shows "—".

## Data and backups

Everything lives in `data/state.json` (daily backups in `data/backups/`). Settings → export/import for a manual copy.

## Morning brief (Jarvis)

This dashboard can play a spoken morning briefing produced by the overnight job in [`../jarvis`](../jarvis). The display shows a sphere that moves with the voice, a themed weather scene, and live captions; the control panel gets a **Morning brief** card with **Play**, **Stop** and **Read** buttons. On the wall display, press `B` to play or stop and `Esc` to stop.

The server reads the finished files from the brief folder (default `~/briefs`; override with `BRIEF_DIR`):

| File | Used for |
|---|---|
| `latest.wav` | the audio |
| `latest.json` | the text, weather details and the card |
| `latest.timeline.json` | caption timing and when the weather section is spoken |

| Endpoint | |
|---|---|
| `GET /api/brief` | what is available: date, weather, text sections, audio, timeline |
| `GET /brief/latest.wav` | the audio (range requests supported) |
| `POST /api/op` `{"op":"brief.play"}` / `{"op":"brief.stop"}` | start/stop on the wall displays; needs the PIN |

Wall displays announce themselves to the server with `/api/stream?role=display`, so the control panel can tell you when none is open. Everything works without the Jarvis job; the card simply says nothing has been produced yet. See [`../docs/how-it-works.md`](../docs/how-it-works.md#the-dashboard-side) for details.

## Environment variables

`PORT`, `HOST`, `VANTA_PIN`, `GITHUB_TOKEN`, `BRIEF_DIR` (where the morning brief files are read from, default `~/briefs`), `FAKE_STATS=1` (simulated CPU/GPU numbers for testing).
