#!/usr/bin/env bash
# Scoreline: builds the whole Android app on CachyOS / Arch Linux.
#
#   chmod +x build-scoreline.sh && ./build-scoreline.sh
#
# What it does:
#   1. Installs Java 17, unzip, curl and adb with pacman if they're missing (asks for your password).
#   2. Sets up the Android SDK in ~/Android/Sdk (or $ANDROID_HOME) and Gradle in ~/.cache/scoreline-build.
#   3. Writes the project to ~/Programming Projects/Vibecodded Projects/Scoreline.
#   4. Builds Scoreline.apk into that folder, and offers to install it if your phone is plugged in.
#
# Options (environment variables):
#   SCORELINE_DIR=/some/path   build somewhere else
#   SCORELINE_UNPACK_ONLY=1    only write the project files, don't build

set -Eeuo pipefail

APP_DIR="${SCORELINE_DIR:-$HOME/Programming Projects/Vibecodded Projects/Scoreline}"
SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/scoreline-build"
JDK_HOME="/usr/lib/jvm/java-17-openjdk"
GRADLE_VERSION="8.9"
CMDLINE_TOOLS_ZIP="commandlinetools-linux-11076708_latest.zip"

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die()  { printf '\n\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }
trap 'die "The build stopped at line $LINENO of this script. The lines above say why."' ERR

[[ $EUID -ne 0 ]] || die "Run this as your normal user, not with sudo. It asks for your password only when it installs packages."

# ---------------------------------------------------------------------------
say "1/6 Writing the project to: $APP_DIR"
mkdir -p "$APP_DIR"
payload_line=$(awk '/^__SCORELINE_PAYLOAD__$/ { print NR + 1; exit }' "$0")
[[ -n "$payload_line" ]] || die "This script is incomplete (the app's files are missing from the end of it). Download it again."
tail -n +"$payload_line" "$0" | base64 -d | tar -xz -C "$APP_DIR"
note "Done. Source code is in $APP_DIR/app/src/main"
if [[ "${SCORELINE_UNPACK_ONLY:-0}" == "1" ]]; then
  say "Project written (SCORELINE_UNPACK_ONLY=1, so not building)."
  exit 0
fi

# ---------------------------------------------------------------------------
say "2/6 Checking system packages"
command -v pacman >/dev/null || die "This script expects an Arch-based system (CachyOS) with pacman."
need=()
[[ -x "$JDK_HOME/bin/javac" ]] || need+=(jdk17-openjdk)
command -v unzip >/dev/null || need+=(unzip)
command -v curl  >/dev/null || need+=(curl)
command -v adb   >/dev/null || need+=(android-tools)
if ((${#need[@]})); then
  note "Installing: ${need[*]}"
  sudo pacman -S --needed --noconfirm "${need[@]}"
else
  note "Java 17, unzip, curl and adb are already installed."
fi
# Use Java 17 just for this build; your system's default Java stays as it is.
export JAVA_HOME="$JDK_HOME"
export PATH="$JAVA_HOME/bin:$PATH"

# ---------------------------------------------------------------------------
say "3/6 Android SDK in $SDK_DIR"
SDKMANAGER="$SDK_DIR/cmdline-tools/latest/bin/sdkmanager"
if [[ ! -x "$SDKMANAGER" ]]; then
  note "Downloading Android command-line tools…"
  tmp=$(mktemp -d)
  curl -fL --retry 3 --progress-bar -o "$tmp/tools.zip" "https://dl.google.com/android/repository/$CMDLINE_TOOLS_ZIP"
  unzip -q "$tmp/tools.zip" -d "$tmp"
  mkdir -p "$SDK_DIR/cmdline-tools"
  rm -rf "$SDK_DIR/cmdline-tools/latest"
  mv "$tmp/cmdline-tools" "$SDK_DIR/cmdline-tools/latest"
  rm -rf "$tmp"
fi
note "Accepting the Android SDK licenses…"
yes 2>/dev/null | "$SDKMANAGER" --sdk_root="$SDK_DIR" --licenses >/dev/null 2>&1 || true
note "Installing Android 14 platform and build tools (first run only)…"
"$SDKMANAGER" --sdk_root="$SDK_DIR" --install "platforms;android-34" "build-tools;34.0.0" "platform-tools" >/dev/null \
  || die "The Android SDK download failed. Check your internet connection and run the script again."
printf 'sdk.dir=%s\n' "$SDK_DIR" > "$APP_DIR/local.properties"

# ---------------------------------------------------------------------------
say "4/6 Gradle $GRADLE_VERSION"
GRADLE="$CACHE_DIR/gradle-$GRADLE_VERSION/bin/gradle"
if [[ ! -x "$GRADLE" ]]; then
  mkdir -p "$CACHE_DIR"
  note "Downloading Gradle…"
  curl -fL --retry 3 --progress-bar -o "$CACHE_DIR/gradle.zip" "https://services.gradle.org/distributions/gradle-$GRADLE_VERSION-bin.zip"
  unzip -q -o "$CACHE_DIR/gradle.zip" -d "$CACHE_DIR"
  rm -f "$CACHE_DIR/gradle.zip"
fi
note "Ready."

# ---------------------------------------------------------------------------
say "5/6 Building Scoreline (the first build downloads libraries and takes a few minutes)"
cd "$APP_DIR"
export BUILD_NUMBER; BUILD_NUMBER=$(date +%y%m%d%H)   # each build gets a higher version, so it installs as an update
"$GRADLE" --no-daemon --console=plain --warning-mode=none assembleRelease
cp app/build/outputs/apk/release/app-release.apk "$APP_DIR/Scoreline.apk"
VERSION="$BUILD_NUMBER"

# ---------------------------------------------------------------------------
say "6/6 Done"
note "Your app: $APP_DIR/Scoreline.apk  (version 2.0.$VERSION)"
if command -v adb >/dev/null && [[ "$(adb get-state 2>/dev/null || true)" == "device" ]]; then
  answer="y"
  if [[ -t 0 ]]; then read -rp "    Your phone is connected. Install Scoreline on it now? [Y/n] " answer || true; fi
  if [[ ! "${answer,,}" =~ ^n ]]; then
    if adb install -r "$APP_DIR/Scoreline.apk"; then
      note "Installed. Open Scoreline on your phone."
    else
      note "Install failed. If the old Scoreline came from somewhere else, uninstall it on the phone first, then run:"
      note "  adb install \"$APP_DIR/Scoreline.apk\""
    fi
  fi
else
  note "To install it, either:"
  note "  - Plug in your phone with USB debugging on and run:  adb install -r \"$APP_DIR/Scoreline.apk\""
  note "  - Or copy Scoreline.apk to your phone (KDE Connect, USB, cloud drive) and tap it there."
fi
exit 0

# Everything below this line is the app's source code, packed. Don't edit it by hand.
__SCORELINE_PAYLOAD__
