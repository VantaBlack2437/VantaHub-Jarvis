#!/usr/bin/env bash
# Manage the VantaHub wall display: a Firefox kiosk window with its OWN profile folder,
# so your everyday Firefox (tabs, logins, windows) is never touched by start or stop.
#
#   kiosk.sh setup     create the profile + prefs (autoplay allowed so the brief can play, no first-run popups)
#   kiosk.sh start     open the dashboard fullscreen; waits for the overnight brief job to finish first
#   kiosk.sh stop      close ONLY the kiosk Firefox (frees the GPU)
#   kiosk.sh status    is it running?
#
# Overrides (environment): KIOSK_URL, KIOSK_PROFILE, KIOSK_FIREFOX, KIOSK_WAIT_MIN
set -u

PROFILE="${KIOSK_PROFILE:-$HOME/.local/share/vantahub-kiosk}"
URL="${KIOSK_URL:-http://localhost:8787/display}"
FIREFOX="${KIOSK_FIREFOX:-firefox}"
WAIT_MIN="${KIOSK_WAIT_MIN:-45}"          # how long start waits for brief.service to finish
UNIT="vantahub-kiosk"                     # name of the transient systemd unit Firefox runs in

say() { echo "[kiosk $(date +%H:%M:%S)] $*"; }

have_systemd() { command -v systemd-run >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }

# pids of the kiosk Firefox: matched by its profile path, so a normal Firefox never matches
kiosk_pids() {
  local esc; esc=$(printf '%s' "$PROFILE" | sed 's/[][\.*^$+?(){}|/]/\\&/g')
  pgrep -f -- "--profile ${esc}( |\$)" 2>/dev/null
}

# A service started by a timer does not inherit the desktop session's display variables, so find them.
desktop_env() {
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  if [ -z "${WAYLAND_DISPLAY:-}" ] && [ -z "${DISPLAY:-}" ]; then
    local s
    for s in "$XDG_RUNTIME_DIR"/wayland-[0-9]*; do
      if [ -S "$s" ]; then export WAYLAND_DISPLAY="$(basename "$s")"; break; fi
    done
    if [ -z "${WAYLAND_DISPLAY:-}" ] && [ -S /tmp/.X11-unix/X0 ]; then export DISPLAY=:0; fi
  fi
  if [ -n "${DISPLAY:-}" ] && [ -z "${XAUTHORITY:-}" ]; then
    local f
    for f in "$XDG_RUNTIME_DIR"/xauth_* "$HOME/.Xauthority"; do
      if [ -f "$f" ]; then export XAUTHORITY="$f"; break; fi
    done
  fi
  [ -n "${WAYLAND_DISPLAY:-}" ] && export MOZ_ENABLE_WAYLAND=1
  export MOZ_NO_REMOTE=1
  if [ -z "${WAYLAND_DISPLAY:-}" ] && [ -z "${DISPLAY:-}" ]; then
    say "no graphical session found (no WAYLAND_DISPLAY or DISPLAY): is anyone logged in?"; return 1
  fi
}

brief_busy() {
  have_systemd || return 1
  case "$(systemctl --user show -p ActiveState --value brief.service 2>/dev/null)" in
    activating|active|reloading|deactivating) return 0 ;;
    *) return 1 ;;
  esac
}

setup() {
  mkdir -p "$PROFILE"
  cat > "$PROFILE/user.js" <<'PREFS'
// Managed by kiosk.sh: rewritten on every "setup".
// Let the page play audio without a click: the morning brief is started remotely from the control panel.
user_pref("media.autoplay.default", 0);
user_pref("media.autoplay.blocking_policy", 0);
user_pref("media.autoplay.block-webaudio", false);
// Quiet kiosk: no first-run pages, crash prompts, default-browser nags, telemetry or save-password popups.
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("startup.homepage_welcome_url", "");
user_pref("startup.homepage_welcome_url.additional", "");
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.sessionstore.resume_from_crash", false);
user_pref("browser.tabs.warnOnClose", false);
user_pref("browser.warnOnQuit", false);
user_pref("browser.newtabpage.enabled", false);
user_pref("full-screen-api.warning.timeout", 0);
user_pref("signon.rememberSignons", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);
PREFS
  say "profile ready: $PROFILE"
}

wait_for_server() {
  local i
  for i in $(seq 1 20); do
    curl -fsS -m 3 -o /dev/null "${URL%/display}/api/state" 2>/dev/null && return 0
    [ "$i" = 1 ] && have_systemd && systemctl --user start vantahub.service 2>/dev/null   # if you run it as a service
    sleep 2
  done
  return 1
}

start() {
  if [ -n "$(kiosk_pids)" ]; then say "already running"; return 0; fi

  local waited=0
  while brief_busy; do                                # never compete with the overnight job for the GPU
    [ "$waited" -ge $((WAIT_MIN * 60)) ] && { say "brief job still running after ${WAIT_MIN} min, giving up"; return 1; }
    [ "$waited" = 0 ] && say "waiting for brief.service to finish..."
    sleep 10; waited=$((waited + 10))
  done

  desktop_env || return 1
  [ -f "$PROFILE/user.js" ] || setup
  wait_for_server || { say "dashboard not reachable at ${URL%/display}: is the VantaHub server running?"; return 1; }

  say "starting Firefox kiosk -> $URL"
  if have_systemd; then
    # Run it in its own transient unit: a oneshot service would otherwise kill it the moment this script exits.
    local envs=() v
    for v in DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_RUNTIME_DIR MOZ_ENABLE_WAYLAND MOZ_NO_REMOTE; do
      [ -n "${!v:-}" ] && envs+=(-E "$v")
    done
    systemd-run --user --quiet --collect --unit="$UNIT" -p TimeoutStopSec=15 "${envs[@]}" \
      "$FIREFOX" --new-instance --profile "$PROFILE" --kiosk "$URL" || return 1
  else
    setsid nohup "$FIREFOX" --new-instance --profile "$PROFILE" --kiosk "$URL" >/dev/null 2>&1 < /dev/null &
  fi
  sleep 4
  if [ -n "$(kiosk_pids)" ]; then say "running"; else say "Firefox did not stay up: try running it by hand: $FIREFOX --profile $PROFILE --kiosk $URL"; return 1; fi
}

stop() {
  local pids i
  have_systemd && systemctl --user stop "$UNIT.service" 2>/dev/null
  pids=$(kiosk_pids)
  if [ -z "$pids" ]; then say "not running"; return 0; fi
  say "stopping kiosk Firefox (pids: $(echo $pids))"
  kill $pids 2>/dev/null                              # polite first: lets Firefox shut down cleanly
  for i in $(seq 1 20); do [ -z "$(kiosk_pids)" ] && break; sleep 0.5; done
  pids=$(kiosk_pids)
  if [ -n "$pids" ]; then kill -9 $pids 2>/dev/null; say "had to force-kill"; fi
  say "stopped"
}

case "${1:-}" in
  setup)  setup ;;
  start)  start ;;
  stop)   stop ;;
  status) if [ -n "$(kiosk_pids)" ]; then say "running (pids: $(echo $(kiosk_pids)))"; else say "not running"; exit 3; fi ;;
  *) echo "usage: $0 {setup|start|stop|status}"; exit 2 ;;
esac
