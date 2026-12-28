# Scoreline

Scores, news, rankings, rosters, play-by-play, betting lines and alerts for the teams you follow,
on an Android phone (built for the Galaxy Z Fold) and a Pebble Time 2.

| Folder | What it is |
| --- | --- |
| `android/` | The Android app. Screens are one HTML file (`app/src/main/assets/index.html`); alerts run natively in Java. |
| `watch/` | The Pebble Time 2 app: C on the watch (`src/c`), JavaScript on the phone (`src/pkjs`), settings page in `config/`. |
| `tools/` | `pack.sh` turns each folder into a one-file build script; the `*-head.sh` files are those scripts' first half. |

## Getting the apps

- **Download:** every change to `android/` or `watch/` builds both apps and publishes them under
  [Releases](../../releases/latest): `Scoreline.apk` for the phone, `Scoreline.pbw` for the watch.
- **Build on your own Linux PC (CachyOS / Arch):** download `build-scoreline.sh` or `build-scoreline-watch.sh` from the
  latest release and run it. Each installs what it needs and builds without touching GitHub.
  To make the scripts from this repo yourself, run `tools/pack.sh`.

## Data sources

ESPN's public APIs for scores, teams, rosters, injuries, odds and news; Google News for team stories;
and the IIHF's game feed (the data behind iihf.com) for the World Juniors, which ESPN doesn't carry.

The signing key (`android/app/scoreline.jks`) is in the repo so that every build, wherever it's made,
can update the app already on your phone.
