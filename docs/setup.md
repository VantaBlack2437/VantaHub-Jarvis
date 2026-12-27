# Setup guide

A start-to-finish walkthrough. The [README quick start](../README.md#quick-start) is the short version; this page covers the parts that tend to go wrong: GPU drivers, the model, the voice, and scheduling.

Everything here was worked out on a desktop with a **GTX 1060 6 GB** running Manjaro (KDE). Adjust for your own setup.

- [1. The GPU and driver](#1-the-gpu-and-driver)
- [2. The LLM server (koboldcpp)](#2-the-llm-server-koboldcpp)
- [3. The model](#3-the-model)
- [4. The Python environment](#4-the-python-environment)
- [5. The voice (VoiceStudio)](#5-the-voice-voicestudio)
- [6. Weather location](#6-weather-location)
- [7. A first dry run](#7-a-first-dry-run)
- [8. The wall display](#8-the-wall-display)
- [9. Scheduling](#9-scheduling)
- [10. A full rehearsal](#10-a-full-rehearsal)
- [11. Making it yours](#11-making-it-yours)

---

## 1. The GPU and driver

Check that the driver works:

```bash
nvidia-smi
```

You should see your card and its memory. Two notes for older (Pascal, GTX 10-series) cards:

- **Newer driver branches may no longer support them.** On Arch-based distributions the GTX 1060 needed the legacy `nvidia-580xx` driver packages. Do not replace them with the mainline `nvidia-utils` if your package manager complains about a conflict. Check which branch supports your card before upgrading.
- **VoiceStudio's GGUF engine uses Vulkan.** Check that Vulkan sees the GPU:
  ```bash
  vulkaninfo --summary        # from the vulkan-tools package
  ```
  Your card should appear as a *discrete GPU*. If only `llvmpipe` is listed, the Vulkan driver is missing.

## 2. The LLM server (koboldcpp)

`brief.py` starts and stops koboldcpp itself, so you only need the binary.

1. Download the Linux CUDA build from the [koboldcpp releases](https://github.com/LostRuins/koboldcpp/releases) page. Use `koboldcpp-linux-x64`. It bundles CUDA 12, which supports Pascal. The `-oldpc` variant is only for CPUs without AVX2 or very old GPUs.
2. Put it in `~/llm/` and make it executable:
   ```bash
   mkdir -p ~/llm/models
   chmod +x ~/llm/koboldcpp-linux-x64
   ```
3. If your paths differ, edit `KCPP_BIN` and `MODEL` at the top of `jarvis/brief.py`.

## 3. The model

A 7B instruct model in Q4_K_M quantisation is the sweet spot for 6 GB: Qwen2.5-7B-Instruct Q4_K_M is about 4.7 GB and follows format instructions well. Get a **single-file** GGUF (some repositories split large models into parts) and save it as `~/llm/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf`. Newer models appear constantly, so check what is current before settling.

Smoke-test it on its own before involving any scripts:

```bash
~/llm/koboldcpp-linux-x64 --model ~/llm/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf \
  --usecublas --gpulayers 99 --contextsize 4096 --flashattention
```

Open `http://localhost:5001`, send a message, and watch `nvidia-smi` in another terminal.

- **Out of memory?** Lower `--gpulayers` (try 24), and remember the desktop and browsers also use VRAM. Set the same value as `GPU_LAYERS` in `brief.py`.
- **`--flashattention` fails?** Remove it here and in `brief.py`.
- **A "thinking" model?** The script strips `<think>` blocks, but you will want thinking turned off to save time.

## 4. The Python environment

```bash
cd jarvis
python -m venv .venv
.venv/bin/pip install -r requirements.txt
```

The systemd units expect the virtual environment at `jarvis/.venv`.

## 5. The voice (VoiceStudio)

`speak.py` talks to [VoiceStudio](https://github.com/debpalash/VoiceStudio)'s local OpenAI-compatible API (`http://127.0.0.1:3900` by default). VoiceStudio must be **running** when `speak.py` runs.

### Which engine

VoiceStudio has several text-to-speech engines. On a 6 GB card the one that worked well was **OmniVoice GGUF**: a quantised build of the OmniVoice model that runs on the GPU through Vulkan, supports voice cloning, and needs only about 1 GB. On the same card, the default PyTorch engine wanted about 6 GB, ran slowly, and loaded the CPU heavily. Pascal cards also lack fast fp16, which hurts PyTorch inference.

Select it with **Ctrl+E** (or Model Catalogue → TTS), then let the app download the weights. The weights carry a non-commercial licence; check VoiceStudio's documentation for current terms.

**Install note:** this engine needs a native runtime that ships with the official **AppImage** build. A distribution package I tried (AUR `voicestudio-bin`, version 0.5.6) did not include it, and the engine could not install: "A file this engine needs is missing or unreadable". If you see that message, try the AppImage. Back up your VoiceStudio config folder first, because both builds share it.

On a GTX 1060 expect roughly 4x slower than real time (about 30 seconds to render 8 seconds of audio). That is fine overnight.

### Cloning a voice

1. In VoiceStudio, create a voice from a clean reference clip: a few seconds to 15 seconds, one speaker, no music or noise.
2. **Give the profile the exact transcript of the clip.** Without it the engine refuses to clone and the API returns HTTP 500 with "needs the words spoken in a voice-clone reference". (Alternatively pick an ASR model in the Model Catalogue so it transcribes the clip itself.)
3. Only clone voices you have the right to use.

### Check it from the command line

```bash
cd jarvis
.venv/bin/python speak.py --voices      # lists profiles with their ids
.venv/bin/python speak.py --check       # renders one line with each matching voice and shows any error
```

Set the id of the profile you want as `VOICE_ID` near the top of `speak.py`. (Names can repeat, so the id is safer than the name.) If a preset voice such as `alloy` works but your clone fails, the problem is the profile, usually the missing transcript.

**Voice consistency:** a preset voice has no fixed identity in a zero-shot model, so each request can sound like a different person. A cloned profile fixes that.

**Unattended mornings:** if VoiceStudio is not running when `speak.py` starts, it exits with a message and the text brief is still written. Either leave the app open overnight, or set `START_CMD` in `speak.py` to a command that launches the backend.

## 6. Weather location

Edit `PLACE` at the top of `jarvis/weather.py`: give `lat` and `lon` for exact coordinates, or set both to `None` and it looks up the `name` (restricted to `country`, so you do not get a same-named city elsewhere). Environment variables `WEATHER_LAT`, `WEATHER_LON` and `WEATHER_NAME` override it. Test:

```bash
.venv/bin/python weather.py
.venv/bin/python weather.py --lat 51.5 --lon -0.12      # try other coordinates
```

## 7. A first dry run

```bash
cd jarvis
.venv/bin/python brief.py --test        # about 2 minutes: 3 items per section, one event query each
cat ~/briefs/latest.txt                 # read what it produced
.venv/bin/python speak.py               # render the audio (VoiceStudio running; koboldcpp is already stopped)
```

Outputs appear in `~/briefs/` (see [how-it-works](how-it-works.md#files-the-job-produces)). If the events section is empty, that is normal at first; see [troubleshooting](troubleshooting.md).

## 8. The wall display

```bash
cd jarvis
./kiosk.sh setup        # creates a dedicated Firefox profile
./kiosk.sh start        # opens http://localhost:8787/display fullscreen
```

**Why a separate profile?** `kiosk.sh stop` finds the browser by its profile path, so it can only ever close this window. Your everyday Firefox is never touched. The profile also allows autoplay, so the briefing can start from your phone without anyone clicking on the display.

**Why a transient service?** `kiosk.sh start` runs Firefox inside its own `systemd-run --user` unit. A browser started directly from a timer-launched service would be killed the moment that service finished.

`start` waits (up to 45 minutes) while `brief.service` is running, so the browser never competes with the LLM for the GPU. It also needs a **logged-in graphical session**; it looks for your Wayland or X11 session variables itself, because timer-launched services do not inherit them. If it cannot find a session it says so in the journal.

The dashboard server must be running (`node vantahub/server.js`, or as a service, see below).

## 9. Scheduling

```bash
cd jarvis
./install-units.sh                 # copies the units to ~/.config/systemd/user with your real paths
./install-units.sh --enable        # ...and enables them
```

`--enable` turns on three things:

| Unit | When | What |
|---|---|---|
| `brief.timer` -> `brief.service` | 01:30 | stops the kiosk, runs `brief.py`, then `speak.py` |
| `kiosk-start.timer` -> `kiosk-start.service` | ~05:00 | opens the wall display (waits if the job is still running) |
| `vantahub.service` | at login | runs the dashboard server |

If you start the dashboard server yourself, enable only the timers: `systemctl --user enable --now brief.timer kiosk-start.timer`.

Also:

```bash
loginctl enable-linger $USER       # let timers run while you are logged out (--enable does this)
systemctl --user list-timers | grep -E "brief|kiosk"
```

**Do not let the PC suspend overnight.** A user timer cannot wake it. Locking the screen is fine. Use `journalctl --user -u brief` and `journalctl --user -u kiosk-start` to see what happened.

## 10. A full rehearsal

Run exactly what runs at night:

```bash
systemctl --user start --no-block brief.service
journalctl --user -u brief -f
```

You should see, in order: the kiosk stopping, koboldcpp starting, the news and events passes, `brief written`, then paragraphs rendering, then `timeline written`. When it finishes, run `./kiosk.sh start` (or wait for 05:00) and tap Play on the control panel.

Typical timings on a GTX 1060: about 7 minutes for the text, about 10 for the audio.

## 11. Making it yours

All in `jarvis/brief.py` unless noted:

- **Sections and feeds:** edit `NEWS`. Each section has its feeds, how many items to read, how many to keep, a `focus` sentence used for scoring, and how many sentences the spoken paragraph gets.
- **Your interests:** edit `TECH_FOCUS`, which steers what scores high.
- **Events:** edit `EVENTS`. Keep queries plain (no `OR` or quotes). Add trusted pages (a club's events page, a calendar) to `pages`; fetching a known page beats searching every time. Use `python brief.py --page URL` to see what the extractor makes of one page.
- **Greeting:** set `NAME`.
- **Weather scene:** edit the colours in `vantahub/public/brief.css`; the card inherits your dashboard theme automatically.
