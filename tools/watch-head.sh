#!/usr/bin/env bash
# Scoreline for Pebble Time 2: builds the watch app on CachyOS / Arch Linux.
#
#   chmod +x build-scoreline-watch.sh && ./build-scoreline-watch.sh
#
# What it does:
#   1. Writes the project to ~/Programming Projects/Vibecodded Projects/Scoreline Watch.
#   2. Installs Node.js, npm, uv and adb with pacman if they're missing (asks for your password).
#   3. Installs the Pebble tool (with its own Python 3.13) and the latest Pebble SDK.
#   4. Builds Scoreline.pbw into that folder.
#   5. If your Android phone is plugged in with USB debugging on, offers to install it on your watch.
#
# Options (environment variables):
#   SCORELINE_WATCH_DIR=/some/path   put the project somewhere else
#   SCORELINE_UNPACK_ONLY=1          only write the project files, don't build
#   PEBBLE_PHONE=192.168.1.50        install over Wi-Fi using the Pebble app's Dev Connection address

set -Eeuo pipefail

APP_DIR="${SCORELINE_WATCH_DIR:-$HOME/Programming Projects/Vibecodded Projects/Scoreline Watch}"
BUILD_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/scoreline-watch-build"

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die()  { printf '\n\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }
trap 'die "The build stopped at line $LINENO of this script. The lines above say why."' ERR

[[ $EUID -ne 0 ]] || die "Run this as your normal user, not with sudo. It asks for your password only when it installs packages."

# ---------------------------------------------------------------------------
say "1/5 Writing the project to: $APP_DIR"
mkdir -p "$APP_DIR"
payload_line=$(awk '/^__SCORELINE_WATCH_PAYLOAD__$/ { print NR + 1; exit }' "$0")
[[ -n "$payload_line" ]] || die "This script is incomplete (the app's files are missing from the end of it). Download it again."
tail -n +"$payload_line" "$0" | base64 -d | tar -xz -C "$APP_DIR"
note "Done. Watch code: src/c   Phone-side code: src/pkjs"
if [[ "${SCORELINE_UNPACK_ONLY:-0}" == "1" ]]; then
  say "Project written (SCORELINE_UNPACK_ONLY=1, so not building)."
  exit 0
fi

# ---------------------------------------------------------------------------
say "2/5 Checking system packages"
command -v pacman >/dev/null || die "This script expects an Arch-based system (CachyOS) with pacman."
need=()
command -v node >/dev/null || need+=(nodejs)
command -v npm  >/dev/null || need+=(npm)
command -v uv   >/dev/null || need+=(uv)
command -v adb  >/dev/null || need+=(android-tools)
if ((${#need[@]})); then
  note "Installing: ${need[*]}"
  sudo pacman -S --needed --noconfirm "${need[@]}"
else
  note "Node.js, npm, uv and adb are already installed."
fi
export PATH="$HOME/.local/bin:$PATH"

# ---------------------------------------------------------------------------
say "3/5 Pebble tool and SDK"
if ! command -v pebble >/dev/null; then
  note "Installing the Pebble tool (uv brings its own Python 3.13, your system Python is untouched)…"
  uv tool install --python 3.13 pebble-tool
else
  uv tool upgrade pebble-tool >/dev/null 2>&1 || true
fi
if ! pebble sdk list 2>/dev/null | grep -q '[0-9]'; then
  note "Installing the latest Pebble SDK (first run only)…"
  pebble sdk install latest
else
  note "Pebble SDK already installed."
fi

# ---------------------------------------------------------------------------
say "4/5 Building Scoreline for the Pebble Time 2"
# The SDK's build system doesn't like spaces in folder names, so build in a space-free copy.
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"
cp -a "$APP_DIR/." "$BUILD_DIR/"
rm -rf "$BUILD_DIR/build" "$BUILD_DIR/Scoreline.pbw"
# the settings page (config/config.html) is bundled into the phone-side code
(cd "$BUILD_DIR" && node -e "const fs=require('fs');fs.writeFileSync('src/pkjs/config.js','// Generated from config/config.html when you build. Edit that file instead.\nmodule.exports = '+JSON.stringify(fs.readFileSync('config/config.html','utf8'))+';\n')")
(cd "$BUILD_DIR" && pebble build)
pbw=$(find "$BUILD_DIR/build" -maxdepth 1 -name '*.pbw' | head -n 1)
[[ -n "$pbw" ]] || die "The build finished but no .pbw file was made. The lines above say why."
cp "$pbw" "$APP_DIR/Scoreline.pbw"

# ---------------------------------------------------------------------------
say "5/5 Done"
note "Your watch app: $APP_DIR/Scoreline.pbw"
installed=0
if [[ -n "${PEBBLE_PHONE:-}" ]]; then
  note "Installing over Wi-Fi to the Pebble app at $PEBBLE_PHONE…"
  pebble install --phone "$PEBBLE_PHONE" "$APP_DIR/Scoreline.pbw" && installed=1
elif command -v adb >/dev/null && [[ "$(adb get-state 2>/dev/null || true)" == "device" ]]; then
  answer="y"
  if [[ -t 0 ]]; then read -rp "    Your phone is connected. Install Scoreline on your watch now? [Y/n] " answer || true; fi
  if [[ ! "${answer,,}" =~ ^n ]]; then
    pebble install --adb "$APP_DIR/Scoreline.pbw" && installed=1
  fi
fi
if ((installed)); then
  note "Installed. Find Scoreline in your watch's app list."
else
  note "To put it on your watch, any one of these works:"
  note "  - Plug your phone in (USB debugging on) and run:  pebble install --adb \"$APP_DIR/Scoreline.pbw\""
  note "  - Pebble app > Devices > ⋯ on your watch > Dev Connection, then:"
  note "      pebble install --phone <the address it shows> \"$APP_DIR/Scoreline.pbw\""
  note "  - Or copy Scoreline.pbw to your phone and open it with the Pebble app."
fi
exit 0

# Everything below this line is the app's source code, packed. Don't edit it by hand.
__SCORELINE_WATCH_PAYLOAD__
