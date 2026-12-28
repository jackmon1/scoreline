# Scoreline for Pebble Time 2

Scores for your teams on your wrist: live, upcoming and recent games, betting lines, game info,
rosters, injuries, rankings, and timeline pins. Built for the Pebble Time 2 (platform `emery`, touchscreen).

## How it works

- `src/c/main.c` – the watch app. It draws screens (lists, score rows, team rows, text pages),
  handles taps and buttons, shows confirmations, and updates the line under the app name in your app list.
- `src/c/parse.c` – reads the compact list format the phone sends.
- `src/pkjs/index.js` – runs on your phone inside the Pebble app, only while Scoreline is open on the watch.
  It gets everything from ESPN, organizes it (favorites, then pinned, then everyone else), and keeps your
  settings: which sports show, which screen the app opens to, favorite and pinned teams.
- `config/config.html` – the settings page that opens from the gear icon next to Scoreline in the Pebble app.
  The build turns it into `src/pkjs/config.js`, so edit the HTML file.
- `resources/images/menu_icon.png` – the icon in your watch's app list.

Battery: nothing runs in the background. Data loads when you open a screen, and screens with live games
refresh every 30 seconds while you're looking at them.

## Using it

- **Tap** a row or press **Select** to open it. Swipe or use **Up/Down** to scroll.
- On a game, tap a **team** for its page: record, games, roster, injuries, schedule, news,
  and the **Favorite** / **Pinned** switches.
- **Add to timeline** puts the game on your timeline with a reminder 30 minutes before.
- Settings live in the Pebble app on your phone: open Scoreline there and tap the gear icon.
  Choose sports, the screen it opens to, and search for teams to make them favorites or pinned.
  Tap Save and your watch updates right away.

## Build

Run `build-scoreline-watch.sh` again any time. It installs what it needs (Node.js, uv, the Pebble tool and SDK),
rewrites this folder from the copy inside the script, builds `Scoreline.pbw` here, and offers to install it.
