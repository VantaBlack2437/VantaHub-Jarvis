# Troubleshooting

Find your symptom, then the cause and fix. Logs to know:

```bash
journalctl --user -u brief -f            # the overnight job
journalctl --user -u kiosk-start         # the 05:00 wall-display start
cat ~/briefs/kcpp.log                    # koboldcpp's output
```

- [The LLM stage](#the-llm-stage)
- [The voice stage](#the-voice-stage)
- [News and events](#news-and-events)
- [The display, captions and the weather scene](#the-display-captions-and-the-weather-scene)
- [Scheduling and the kiosk](#scheduling-and-the-kiosk)

---

## The LLM stage

| Symptom | Cause and fix |
|---|---|
| `koboldcpp exited early, see ~/briefs/kcpp.log` | Usually out of VRAM. Lower `GPU_LAYERS` in `brief.py` (try 24), close other GPU users (VoiceStudio's window, browsers), and read `kcpp.log` for the exact error. |
| Fails on `--flashattention` | Remove the flag from the command in `brief.py`. |
| Illegal instruction on start | Your CPU lacks AVX2; use the `-oldpc` koboldcpp build. |
| The brief attributes something to the wrong company or person | A small model blended two stories. The prompts already forbid it; a larger model helps, or lower the number of items kept per section. |
| koboldcpp keeps holding the GPU after a test | `brief.py` only stops a server **it** started. If you started koboldcpp by hand, stop it by hand before running the voice step. |

## The voice stage

| Symptom | Cause and fix |
|---|---|
| `speak.py`: "VoiceStudio backend isn't reachable" | VoiceStudio is not running, or is on another port. Start it, or set `BASE` / `START_CMD` in `speak.py`. |
| HTTP 500: "This engine needs the words spoken in a voice-clone reference" | The cloned profile has no transcript. Add the exact words of the reference clip to the profile (or pick an ASR model in VoiceStudio's Model Catalogue). Test with `python speak.py --check`. |
| `--check` works for a preset voice but not for your clone | Same cause: the profile, not the engine. |
| Two voice profiles with the same name | `speak.py` picks the first match. Use the id from `--voices` as `VOICE_ID`. |
| Every paragraph sounds like a different person | A preset voice has no fixed identity in a zero-shot model. Use a cloned profile. |
| "A file this engine needs is missing or unreadable" (OmniVoice GGUF) | Your VoiceStudio build lacks the engine's native runtime, and the in-app download is blocked until it exists. The official AppImage includes it; a distribution package I tried (0.5.6) did not. Back up VoiceStudio's config folder before switching, since the builds share it. |
| "GPU not in this torch build's archs" (`sm_61`) / very slow / heavy CPU use | The PyTorch engine does not support Pascal cards in newer builds, and Pascal has weak fp16. Use the **OmniVoice GGUF** engine (Vulkan). |
| `vulkaninfo` lists only `llvmpipe` | No Vulkan driver for the GPU. Install your distribution's Vulkan package for your NVIDIA driver (on Arch: `nvidia-utils` or its `580xx` equivalent). |
| Rendering is slow | About 4x slower than real time on a GTX 1060 is normal. It runs overnight; paragraphs are cached, so a retry resumes. |
| I changed the voice but the audio did not change | The cache is per date **and** voice, so this should not happen with the current `speak.py`. If you use an older copy, delete `~/briefs/audio/<today>`. |

## News and events

| Symptom | Cause and fix |
|---|---|
| Events section always says "no confirmed upcoming events" | Normal until you give it good sources. Searches often return nothing useful, and many event sites render with JavaScript. Add trusted pages to `EVENTS[...]["pages"]`, and keep queries plain. Run `python brief.py --page URL` to see what the extractor sees. |
| Log says `search failed ... No results found` | The search engine returned nothing for that query. Operators such as `OR` and quotes make this likelier; the current queries avoid them. Searches are also rate-limited, so the script waits between them. |
| `skipped (almost no text, probably JavaScript-rendered)` | That page needs a real browser to render. Find a plain-HTML page for the same events, or an RSS/ICS feed. |
| "Nothing notable" in a news section | Nothing scored above that section's `min_score`. In `--test` mode only 3 items are read, so this is expected there. |
| "I could not fetch the weather this morning" | The Open-Meteo call failed (network or a bad location). Run `python weather.py` to see the error. |
| Weather is for the wrong place | Set `PLACE` in `weather.py` (use `lat`/`lon` for exactness). A bare name is restricted by `country`. |

## The display, captions and the weather scene

| Symptom | Cause and fix |
|---|---|
| No captions and no weather scene | There is no valid `latest.timeline.json`. Run `speak.py` again (it reuses cached paragraphs, so it is quick), then check `http://localhost:8787/api/brief`: `timeline` must not be `null`. A timeline from a different audio file is ignored on purpose. |
| No weather scene but captions work | The brief has no weather data (the fetch failed) or the audio has no `weather` segment. Check `latest.json` for `sections.weather.data`. |
| The control panel says "No wall display is open right now" | No wall display page is connected to the server. Open `/display` (or run `./kiosk.sh start`). |
| Pressing Play asks for a PIN, or fails | Writes need the PIN. It is printed when the server first starts and stored in `vantahub/data/config.json`. |
| "No briefing to play yet" | `~/briefs/latest.wav` does not exist. Run the job (or `speak.py`). The server reads `BRIEF_DIR` if you moved the folder. |
| The overlay shows "Tap to start your briefing" | The browser blocked autoplay. Use the kiosk profile (`./kiosk.sh setup`), which allows it, or click once. |
| Sound but the sphere only drifts | The audio analyser could not be created (for example, the browser blocked the audio context). The sphere falls back to a calm idle motion. Reload the display; use the kiosk profile. |
| The sphere stutters | Set **Settings -> Effects -> Lite** in the control panel (fewer dots, no glow), and make sure nothing else is using the GPU. |
| The display reloads mid-briefing | It should not: the 04:00 auto-reload is suppressed during playback. If you edited `display.js`, check that guard is still there. |

## Scheduling and the kiosk

| Symptom | Cause and fix |
|---|---|
| Timers never fire overnight | Run `loginctl enable-linger $USER` so user timers run while you are logged out, and make sure the machine does not suspend (a user timer cannot wake it). `systemctl --user list-timers` shows the next run. |
| The brief ran but there is no audio | VoiceStudio was not running at 01:30. The text brief is still written. Leave the app open, or set `START_CMD` in `speak.py`. The voice step is a separate unit line (`ExecStartPost`), so its failure never marks the brief itself as failed. |
| The wall display did not open at 05:00 | It needs a logged-in graphical session. See `journalctl --user -u kiosk-start`; `kiosk.sh` searches for your Wayland or X11 session itself and says if it finds none. Also check that the dashboard server is running. |
| `kiosk.sh start` says "dashboard not reachable" | The server is not running. `node vantahub/server.js`, or enable `vantahub.service`. |
| I worry `kiosk.sh stop` will close my normal Firefox | It cannot: it only matches the dedicated kiosk profile's path. A Firefox you started yourself with another profile (or none) is never matched. |
| Firefox opens but is not fullscreen / wrong monitor | Kiosk mode opens on the primary monitor. Move it with your window manager's rules, or make the wall monitor primary. |
| Port 8787 already in use after `install-units.sh --enable` | You started the server by hand and also enabled `vantahub.service`. Stop one of them, or enable only the timers. |
| `install-units.sh` wrote units but nothing runs | The units are installed, not enabled. Run it with `--enable`, or `systemctl --user enable --now brief.timer kiosk-start.timer`. |
