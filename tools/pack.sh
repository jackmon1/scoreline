#!/usr/bin/env bash
# Rebuilds the two one-file build scripts from the source in this repo:
#   build-scoreline.sh        the Android app (android/)
#   build-scoreline-watch.sh  the Pebble Time 2 app (watch/)
# Each script carries its source packed at the end, so it builds without downloading anything from GitHub.
set -euo pipefail
cd "$(dirname "$0")/.."
# the watch settings page is bundled into the phone-side code
node -e "const fs=require('fs');fs.writeFileSync('watch/src/pkjs/config.js','// Generated from config/config.html when you build. Edit that file instead.\nmodule.exports = '+JSON.stringify(fs.readFileSync('watch/config/config.html','utf8'))+';\n')"
pack() { # head, source folder, output
  { cat "$1"; tar --exclude=build --exclude=.gradle --sort=name --owner=0 --group=0 --numeric-owner -czf - -C "$2" . | base64; } > "$3"
  chmod +x "$3"
  echo "Wrote $3 ($(du -h "$3" | cut -f1))"
}
pack tools/build-head.sh android build-scoreline.sh
pack tools/watch-head.sh watch build-scoreline-watch.sh
