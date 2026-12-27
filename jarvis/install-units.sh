#!/usr/bin/env bash
# Install the systemd *user* units, with this checkout's real paths filled in.
#
#   ./install-units.sh                 copy the units to ~/.config/systemd/user and reload systemd
#   ./install-units.sh --enable        ...and also switch on the nightly brief, the 05:00 wall display
#                                      and the dashboard server, and let timers run while logged out
#   ./install-units.sh --dest DIR      write the filled-in units to DIR only (no systemd calls; for inspection)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
jarvis="$here"
hub="$(cd "$here/../vantahub" && pwd)"
node_bin="$(command -v node || echo /usr/bin/node)"
dest="$HOME/.config/systemd/user"; enable=0; dry=0
while [ $# -gt 0 ]; do
  case "$1" in
    --enable) enable=1 ;;
    --dest) dest="$2"; dry=1; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

mkdir -p "$dest"
for f in "$here"/systemd/*.service "$here"/systemd/*.timer; do
  sed -e "s#@JARVIS_DIR@#$jarvis#g" -e "s#@VANTAHUB_DIR@#$hub#g" -e "s#@NODE@#$node_bin#g" "$f" > "$dest/$(basename "$f")"
  echo "installed $(basename "$f")"
done
[ "$dry" = 1 ] && { echo "units written to $dest (systemd not touched)"; exit 0; }

systemctl --user daemon-reload
if [ "$enable" = 1 ]; then
  systemctl --user enable --now vantahub.service brief.timer kiosk-start.timer
  loginctl enable-linger "$USER" || echo "could not enable lingering; timers will only run while you are logged in"
  systemctl --user list-timers | grep -E "brief|kiosk" || true
else
  echo
  echo "Not enabled yet. When you are ready:"
  echo "  systemctl --user enable --now vantahub.service brief.timer kiosk-start.timer"
  echo "  loginctl enable-linger \$USER"
fi
